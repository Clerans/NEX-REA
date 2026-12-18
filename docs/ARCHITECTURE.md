# NEXVISION AI — Product Requirements & System Architecture

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Product:** NEXVISION AI (Independent, Production-Grade Multi-Provider AI Workspace)  
**Document Version:** 1.0.0  
**Status:** Proposed (Pre-Implementation Gate)  

---

## 1. Product Requirements Document (PRD) Summary

### 1.1 Vision & Positioning
**NEXVISION AI** is an independent, self-hostable, production-grade AI workspace engineered by **NEXVISION TECHNOLOGIES (PVT) LTD**. Inspired by the ergonomics, clarity, and artifact-centric workflows of modern conversational AI workspaces (such as Claude), NEXVISION AI eliminates single-vendor lock-in through a unified **multi-provider architecture** supporting **OpenAI, Anthropic, Google Gemini, OpenRouter, and local Ollama** instances, alongside **MCP (Model Context Protocol)** tool integration, **Projects**, **Versioned Artifacts**, **Persistent Memory**, **Agent Loops**, and **Enterprise-Grade Usage Metering & Security**.

### 1.2 Core User Personas
1. **Individual Builder / Researcher:** Uses Bring-Your-Own-Key (BYOK) or local Ollama models with clean chat, live code/markdown/SVG/HTML artifacts, and project file context.
2. **Engineering Team / Org Admin:** Configures shared workspace provider keys, model routing & fallback policies, MCP tool servers, tool approval rules, and per-user/per-project token & cost budgets.
3. **AI/Platform Developer:** Connects external MCP tools (`stdio` and Streamable HTTP), custom tool permissions, and autonomous multi-step agent runs with full trace observability.

### 1.3 Functional Requirements (FR)

| ID | Domain | Requirement |
|---|---|---|
| **FR-01** | **Multi-Provider Adapters** | Unified adapter contract for **OpenAI**, **Anthropic**, **Gemini**, **OpenRouter**, and **Ollama** supporting streaming chat, structured tool calling, reasoning/thinking blocks (where supported), vision/file inputs, and dynamic model capability metadata. |
| **FR-02** | **Model Routing & Resilience** | Policy-based router supporting explicit model selection, capability matching (context window, tools, vision), automatic fallback chains, circuit breakers, and bounded exponential-backoff retries on transient `429`/`5xx`/network errors. |
| **FR-03** | **SSE Streaming Conversations** | Real-time Server-Sent Events (SSE) streaming with cancellation (`AbortController`), message editing/regeneration, conversation branching, search, pinning, and clean Markdown/code/LaTeX/thinking-block rendering. |
| **FR-04** | **Projects & Knowledge Base** | Workspaces/Projects with custom system instructions, uploaded files/documents, chunking/indexing, and retrieval injection into conversation prompts with explicit source citations. |
| **FR-05** | **Sandboxed Artifacts** | Side-by-side versioned Artifacts panel (code, Markdown, Mermaid diagrams, SVG, sandboxed HTML/React previews) with diffing, version history, copy/download, and strict CSP iframe isolation. |
| **FR-06** | **Persistent Memory** | Explicit user-inspectable & editable memory items (user-level and project-level) with provenance, confidence/relevance, and opt-out controls. |
| **FR-07** | **Tools, Permissions & MCP** | Built-in tool registry + external MCP host (`stdio` and Streamable HTTP) with per-tool permission policies (`auto`, `ask`, `deny`), interactive approval cards in chat, and bounded result delivery. |
| **FR-08** | **Agent Execution Loop** | Multi-step tool-using agent loop with configurable max steps, token/cost budget guardrails, live step timeline, human-in-the-loop pause/approval, and abort support. |
| **FR-09** | **Usage Metering & Observability** | Immutable token & estimated-cost ledger per request, provider, model, project, and user; TTFT & latency histograms; structured request-scoped logging (`traceId`). |
| **FR-10** | **Secure API Key Management** | Envelope encryption (`AES-256-GCM`) for stored provider credentials, strict write-only API key UX (masked prefixes only on read), zero secret logging, and SSRF validation on custom base URLs (e.g., Ollama / MCP HTTP). |

### 1.4 Non-Functional Requirements (NFR)
- **Correctness & Honesty:** Zero mocked production integrations; every provider adapter, DB query, SSE stream, and tool runner executes real code verified against real test suites.
- **Security:** Helmet headers, CSRF/origin checks, strict CORS, rate limiting via Redis, Argon2id/scrypt password hashing + HTTP-only secure session/JWT cookies, sandboxed artifact iframes (`sandbox="allow-scripts"` without `allow-same-origin`).
- **Performance:** Time-to-first-token (TTFT) relay overhead `< 25 ms` over provider response; virtualized message lists for long threads; Redis caching for model catalogs and rate limits.
- **Accessibility & UX:** WCAG 2.2 AA baseline, keyboard navigation (`Cmd/Ctrl+K`, `Esc` to stop generation), responsive split-pane layout (sidebar + thread + artifact/inspector drawer).

---

## 2. Technology Stack & Monorepo Layout

### 2.1 Approved Stack
- **Frontend:** React 19, Vite, TypeScript (5.8/5.9), Tailwind CSS, `shadcn/ui` (Radix primitives + Lucide icons)
- **Backend:** Node.js (`v24.23.0`), Express, TypeScript, Zod (runtime schema validation), Pino (structured logging)
- **Data & State:** PostgreSQL 16 (via Prisma ORM), Redis 7 (`ioredis` for rate limits, pub/sub, stream state, caching)
- **Protocols & SDKs:** Official `@modelcontextprotocol/sdk` (`stdio` + Streamable HTTP), standard `fetch` / official provider SDKs
- **Infrastructure & Quality:** npm workspaces, Docker & Docker Compose, Vitest, Supertest, Playwright, ESLint/Oxlint, Prettier

### 2.2 Modular Workspace Structure

```text
NEXVISION AI/
├── apps/
│   ├── web/                     # React 19 + Vite + Tailwind + shadcn/ui client
│   └── api/                     # Express HTTP/SSE API server & composition root
├── packages/
│   ├── shared/                  # Shared DTOs, Result/Error algebra, Zod schemas, SSE event types
│   ├── observability/           # Pino logger, trace context, redaction, metrics primitives
│   ├── providers/               # Provider adapters (OpenAI, Anthropic, Gemini, OpenRouter, Ollama)
│   ├── routing/                 # Model catalog, capability matching, fallback, retries, circuit breaker
│   ├── conversations/           # Threads, branching message trees, prompt assembly, SSE orchestration
│   ├── projects/                # Project instructions, file ingestion, chunking & retrieval
│   ├── artifacts/               # Artifact parser, versioning, mime/type validation
│   ├── memory/                  # User/project memory extraction, CRUD & retrieval
│   ├── tools/                   # Built-in tool registry, permission engine, approval state machine
│   ├── mcp/                     # MCP client/host manager (stdio + Streamable HTTP), tool discovery
│   ├── agents/                  # Bounded multi-step agent loop, supervisor delegation & shared budgets
│   ├── agent-profiles/          # Specialist agent profiles, versioning & permission intersection
│   ├── browser/                 # Isolated Playwright research runner & SSRF interception
│   ├── coding/                  # Authorized repository inspection, allowlisted commands & diff staging
│   └── workflows/               # DAG-validated workflow execution & timezone-aware scheduler
├── prisma/
│   ├── schema.prisma            # PostgreSQL schema
│   └── migrations/              # Versioned SQL migrations
├── docker/                      # Dockerfiles (api, web, postgres, redis)
├── docs/                        # Audit, architecture, API contracts, runbooks
├── AGENTS.md                    # Engineering & agent operating rules
├── CHANGELOG.md                 # Release & milestone changelog
├── PROGRESS.md                  # Phase-by-phase verification tracker
└── docker-compose.yml           # Local & production-like stack orchestration
```

**Dependency Rule (adapted from REA's inward-dependency discipline):**
- `packages/shared` and `packages/observability` have **zero** dependencies on other internal packages.
- Domain/capability packages (`providers`, `routing`, `conversations`, `projects`, `artifacts`, `memory`, `tools`, `mcp`, `agents`) depend **only** on `shared`, `observability`, and clean port interfaces—never on Express `Request`/`Response` or React UI.
- `apps/api` acts as the **composition root** binding Prisma repositories, Redis clients, encrypted credential stores, and HTTP/SSE routes.

---

## 3. High-Level System Architecture

```mermaid
flowchart LR
    UI["React 19 Web Workspace\n(Chat, Artifacts, Projects, MCP UI)"] -->|HTTPS / REST + SSE| API["Express API Gateway\n(Auth, Rate Limit, Validation)"]
    
    subgraph Core["Modular Domain Packages"]
        CONV["conversations"]
        PROJ["projects"]
        MEM["memory"]
        ART["artifacts"]
        TOOL["tools + permissions"]
        AGENT["agents loop"]
        ROUTE["routing + retries"]
    end

    API --> CONV
    API --> PROJ
    API --> MEM
    API --> ART
    API --> AGENT
    AGENT --> TOOL
    CONV --> ROUTE
    AGENT --> ROUTE

    ROUTE --> PROV["providers\n(OpenAI | Anthropic | Gemini | OpenRouter | Ollama)"]
    TOOL --> MCP["mcp host\n(stdio / Streamable HTTP)"]

    API --> PG[("PostgreSQL\n(Prisma)")]
    API --> RD[("Redis\n(Rate Limit / PubSub / Cache)")]
    PROV -->|Encrypted BYOK| PG
```

### 3.1 Streaming & Tool Execution Flow (SSE)
1. Client sends `POST /api/v1/conversations/:id/messages` with `Accept: text/event-stream` and an `Idempotency-Key`.
2. `conversations` loads thread history (up to selected leaf message for branching), injects `projects` context and relevant `memory` items, and passes normalized `ModelRequest` to `routing`.
3. `routing` selects the target provider/model (applying health checks and fallback policy) and opens a streaming call through the `providers` adapter.
4. `apps/api` relays normalized SSE frames (`message.start`, `thinking.delta`, `content.delta`, `artifact.open`/`delta`, `tool.call`, `usage.recorded`, `message.done`) while writing incremental assistant state and checking `req.on('close')` -> `AbortController.abort()`.
5. If the model emits a tool call:
   - `tools` evaluates the workspace/user permission policy (`auto`, `ask`, `deny`).
   - For `ask`, the stream emits `tool.approval_required` with an `approvalId`, persists pending state in PostgreSQL/Redis, and suspends until the user calls `POST /api/v1/tool-approvals/:approvalId` (approve/deny).
   - Approved tools execute via built-in runners or the `mcp` host, enforce output byte limits, record audit logs, and feed the tool result back into the next turn of the `agents` loop.

---

## 4. Provider & Routing Architecture (`packages/providers`, `packages/routing`)

### 4.1 Unified `AIProviderAdapter` Contract
Every adapter implements a strict interface:
- `id`: `'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'ollama'`
- `listModels(credentials, options)`: fetches live available models (or curated + live `/api/tags` for Ollama, `/models` for OpenAI/OpenRouter) and maps capability flags (`supportsStreaming`, `supportsTools`, `supportsVision`, `supportsReasoning`, `contextWindow`, `pricing`).
- `streamChat(request, credentials, signal)`: returns `AsyncIterable<NormalizedProviderEvent>` normalizing vendor-specific chunks (OpenAI Responses/Chat Completions SSE, Anthropic `message_start`/`content_block_delta`, Gemini `generateContentStream`, OpenRouter OpenAI-compatible + provider routing metadata, Ollama NDJSON/OpenAI stream).
- `healthCheck(credentials)`: validates key/endpoint connectivity without leaking secrets in error payloads.

### 4.2 Routing, Retries & Circuit Breaker
- **Model Resolution:** Accepts explicit `provider:model` or logical tier/alias (e.g., `fast`, `balanced`, `reasoning`, `local`), checking capability constraints (`requiresTools`, `requiresVision`, `minContextTokens`).
- **Retry Policy:** Bounded exponential backoff with full jitter (`maxRetries: 2` before fallback) strictly for idempotent pre-stream failures (`408`, `429` respecting `Retry-After`, `502`, `503`, `504`, connection reset). Never retries after first token has already streamed to the client (switches to structured `error` event with partial message persistence).
- **Circuit Breaker:** Redis-backed per-provider sliding window error counter; trips `OPEN` for cooldown window on sustained `5xx`/timeout failures and routes to next candidate in the fallback chain.

---

## 5. Database Design (PostgreSQL + Prisma & Redis)

### 5.1 PostgreSQL Entities (`prisma/schema.prisma`)
1. **Identity & Tenancy**
   - `User`: `id`, `email` (unique), `passwordHash`, `displayName`, `role`, `createdAt`, `updatedAt`
   - `Session`: `id`, `userId`, `familyId`, `refreshTokenHash`, `replacedBySessionId`, `revokedAt`, `revokedReason`, `expiresAt`, `ipAddress`, `userAgent`
   - `Organization`: `id`, `name`, `slug`, `createdById`
   - `Workspace`: `id`, `type` (`PERSONAL` | `ORGANIZATION`), `name`, `slug`, `ownerUserId`, `organizationId` (DB `CHECK` constraint `workspaces_tenancy_xor_chk`)
   - `Role`, `Permission`, `RolePermission`, `OrganizationMembership`: RBAC with system roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and org-scoped memberships
2. **Providers & Credentials**
   - `ProviderRegistry`: canonical provider catalog (`openai`, `anthropic`, `gemini`, `openrouter`, `ollama`)
   - `ProviderCredential`: `id`, `workspaceId`, `providerId`, `label`, `baseUrl` (SSRF-validated), `kmsProvider`, `kmsKeyId`, `keyVersion`, `encryptedDek`, `dekIv`, `dekAuthTag`, `encryptedSecret`, `secretIv`, `secretAuthTag`, `keyMask`, `isEnabled`, `lastVerifiedAt`
   - `ModelPreference` *(Phase 2)*: `id`, `workspaceId`, `userId`, `organizationId`, `mode` (`MANUAL` | `AUTO`), `preferredProvider`, `preferredModel`, `strategy`, `fallbackPolicyJson`, `orgPolicyJson`
3. **Projects & Knowledge**
   - `Project`: `id`, `workspaceId`, `name`, `description`, `systemPrompt`, `defaultModel`, `createdById`
   - `ProjectFile`: `id`, `projectId`, `filename`, `mimeType`, `sizeBytes`, `sha256`, `storagePath`, `status` (`PENDING` | `INDEXED` | `FAILED`)
   - `ProjectChunk`: `id`, `fileId`, `projectId`, `chunkIndex`, `content`, `tokenCount`, `tsv` (PostgreSQL `tsvector` full-text index; extensible to `pgvector` in future)
4. **Conversations, Branching & Artifacts**
   - `Conversation`: `id`, `workspaceId`, `createdById`, `title`, `systemPrompt`, `activeBranchId`, `isArchived`, `createdAt`, `updatedAt`
   - `ConversationBranch`: `id`, `conversationId`, `name`, `headMessageId`, `parentBranchId`, `forkFromMessageId`, `createdById`
   - `Message`: `id`, `conversationId`, `branchId`, `parentId`, `sequenceNumber`, `role` (`SYSTEM` | `USER` | `ASSISTANT` | `TOOL`), `status` (`PENDING` | `STREAMING` | `COMPLETED` | `STOPPED` | `FAILED`), `contentBlocksJson`, `textContent`, `providerSlug`, `modelId`, `finishReason`, `isEdited`, `createdAt`
   - `Generation` & `GenerationEvent`: decoupled generation state (`QUEUED` | `STREAMING` | `COMPLETED` | `STOPPED` | `FAILED`), `idempotencyKey` (`@@unique([workspaceId, idempotencyKey])`), and ordered replayable SSE events (`@@unique([generationId, sequence])`)
   - `Artifact`: `id`, `conversationId`, `workspaceId`, `slug`, `title`, `kind` (`CODE` | `MARKDOWN` | `HTML` | `SVG` | `MERMAID` | `REACT`), `language`, `currentVersionId`
   - `ArtifactVersion`: `id`, `artifactId`, `messageId`, `versionNumber`, `content`, `sha256`, `createdAt`
5. **Memory, Tools, MCP & Agents**
   - `MemoryItem`: `id`, `workspaceId`, `userId`, `projectId` (nullable), `scope` (`USER` | `PROJECT`), `content`, `sourceMessageId`, `isActive`, `createdAt`, `updatedAt`
   - `McpServerConfig`: `id`, `workspaceId`, `name`, `transport` (`STDIO` | `STREAMABLE_HTTP`), `command`, `argsJson`, `url`, `encryptedEnv`, `isEnabled`, `allowedToolsJson`
   - `ToolPermissionRule`: `id`, `workspaceId`, `toolPattern`, `effect` (`AUTO` | `ASK` | `DENY`), `updatedById`
   - `ToolInvocation`: `id`, `conversationId`, `messageId`, `agentRunId` (nullable), `toolName`, `mcpServerId` (nullable), `argumentsJson`, `status` (`PENDING_APPROVAL` | `APPROVED` | `DENIED` | `RUNNING` | `SUCCEEDED` | `FAILED`), `resultJson`, `durationMs`, `approvedById`
   - `AgentRun`: `id`, `conversationId`, `status`, `maxSteps`, `stepsExecuted`, `budgetUsd`, `spentUsd`, `errorMessage`, `startedAt`, `completedAt`
6. **Metering & Audit**
   - `BillingUsageRecord`: immutable append-only ledger (`BigInt` pico-USD: `providerCostPicoUsd`, `estimatedCostPicoUsd`, `currency`, `inputTokens`, `outputTokens`, `cachedTokens`, `reasoningTokens`, `billingMetadataJson`; protected against `UPDATE` by PostgreSQL trigger `billing_usage_records_immutable_update_trg`)
   - `UsageAnalyticsDaily`: separate daily rollup per `[workspaceId, day, providerSlug, modelId]`
   - `AuditLog`: `id`, `workspaceId`, `organizationId`, `actorUserId`, `action`, `resourceType`, `resourceId`, `correlationId`, `ipAddress`, `metadataJson`, `createdAt`

### 5.2 Redis Keyspace Design
- `ratelimit:{scope}:{id}` — sliding-window API & LLM request throttling
- `auth:fail:email:{email}`, `auth:fail:ip:{ip}`, `auth:lock:email:{email}` — login brute-force lockout
- `cb:provider:failures:{provider}`, `cb:provider:open_until:{provider}`, `cb:model:down:{provider}:{model}` — provider circuit breakers & per-model health
- `gen:cancel:{generationId}` — cross-instance generation cancellation pub/sub channel

---

## 6. API Contracts (`/api/v1`)

All endpoints validate input with Zod, return structured JSON errors (`{ error: { code, message, correlationId, details? } }`), and enforce workspace scoping.

### 6.1 Core Endpoints
- **Auth & Workspace:**
  - `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`, `GET /api/v1/auth/me`
  - `GET / POST /api/v1/workspaces`, `GET /api/v1/workspaces/:wid`, `GET /api/v1/workspaces/:wid/audit-logs`
  - `GET / POST /api/v1/organizations`, `GET / POST /api/v1/organizations/:oid/members`, `PATCH /api/v1/organizations/:oid/members/:mid`
- **Providers & Routing:**
  - `GET /api/v1/providers/registry`
  - `GET /api/v1/workspaces/:wid/providers` (returns masked key metadata only—never raw keys)
  - `POST /api/v1/workspaces/:wid/providers` (encrypts secret at rest, validates URL against SSRF rules)
  - `DELETE /api/v1/workspaces/:wid/providers/:pid`
  - `GET /api/v1/workspaces/:wid/models` (capability catalog, circuit status, org policy restriction flags)
  - `PUT /api/v1/workspaces/:wid/model-preferences` (routing mode, preferred model, org policy rules)
- **Conversations & SSE Streaming:**
  - `GET / POST /api/v1/workspaces/:wid/conversations`, `GET /api/v1/conversations/:cid`
  - `POST /api/v1/conversations/:cid/messages` → **SSE stream (`text/event-stream`)** or `202` async JSON (`Idempotency-Key` deduplicated)
  - `GET /api/v1/generations/:gid/events` (SSE replay/reconnect via `Last-Event-ID` or `?afterSequence=N`)
  - `POST /api/v1/generations/:gid/stop` (aborts in-flight generation)
  - `POST /api/v1/conversations/:cid/branch` (create or switch active branch)
- **Artifacts:**
  - `GET /api/v1/conversations/:cid/artifacts`
  - `GET /api/v1/artifacts/:aid/versions`
  - `POST /api/v1/artifacts/:aid/versions` (manual user edit creates new version)
- **Projects & Memory:**
  - `GET / POST / PATCH / DELETE /api/v1/workspaces/:wid/projects`
  - `POST /api/v1/projects/:pid/files` (multipart upload, size/mime validation, chunking & indexing)
  - `GET / POST / PATCH / DELETE /api/v1/workspaces/:wid/memory`
- **Tools, Approvals, MCP & Agents:**
  - `GET / PUT /api/v1/workspaces/:wid/tool-permissions`
  - `POST /api/v1/tool-approvals/:invocationId` (`{ decision: "approve" | "deny", rememberRule?: boolean }`)
  - `GET / POST / DELETE /api/v1/workspaces/:wid/mcp-servers`
  - `POST /api/v1/mcp-servers/:id/test` (connects, lists tools, returns capability & health report)
- **Usage & Health:**
  - `GET /api/v1/workspaces/:wid/usage` (aggregated tokens, cost, latency by provider/model/day)
  - `GET /api/v1/health/live`, `GET /api/v1/health/ready` (checks PostgreSQL + Redis connectivity)

### 6.2 Standardized SSE Event Envelope
```text
event: message.start
data: {"conversationId":"...","userMessageId":"...","assistantMessageId":"...","provider":"anthropic","model":"claude-sonnet-4-5"}

event: thinking.delta
data: {"messageId":"...","delta":"Analyzing constraints..."}

event: content.delta
data: {"messageId":"...","delta":"Here is the implementation..."}

event: artifact.open
data: {"artifactId":"...","version":1,"kind":"CODE","language":"typescript","title":"router.ts"}

event: artifact.delta
data: {"artifactId":"...","delta":"export function routeModel(...) {"}

event: tool.approval_required
data: {"invocationId":"...","toolName":"mcp.rea.inspect_artifact","arguments":{...}}

event: tool.result
data: {"invocationId":"...","status":"SUCCEEDED","preview":"..."}

event: usage.recorded
data: {"inputTokens":1240,"outputTokens":480,"estimatedCostUsd":0.0109,"ttftMs":310,"latencyMs":2840}

event: message.done
data: {"messageId":"...","finishReason":"stop"}
```

---

## 7. Security Model

1. **API Key Envelope Encryption:**
   - Master encryption key (`NEXVISION_MASTER_KEY`, 32-byte base64/hex env secret, rotated via `keyVersion`) encrypts per-credential secrets using **AES-256-GCM** with random 96-bit IVs and authenticated `workspaceId + provider` AAD.
   - Plaintext API keys are decrypted **in memory only** inside the provider dispatch boundary and **never** returned by any API endpoint, written to logs, or stored in Redis/localStorage.
2. **SSRF & Endpoint Safety:**
   - Custom base URLs (Ollama, OpenRouter, Streamable HTTP MCP servers) are validated against scheme allowlists (`https://`, or `http://` only for explicitly permitted loopback/private dev hosts via `ALLOW_LOCAL_PROVIDER_URLS=true`), blocking cloud metadata IPs (`169.254.169.254`, link-local ranges).
   - `stdio` MCP servers are restricted to workspace admin/owner roles and disabled in multi-tenant untrusted mode unless `ENABLE_STDIO_MCP=true` with an explicit command allowlist.
3. **Artifact Sandbox Isolation:**
   - HTML/SVG/React artifact previews render inside `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` on strict Content-Security-Policy headers, **without** `allow-same-origin`, preventing DOM/cookie/session access to the main app.
4. **Tool Execution Governance:**
   - Default permission stance is **fail-closed (`ASK`)** for any tool with side effects (`external_mutation` / `network` / `filesystem_write`), `AUTO` only for explicitly safe read-only tools or admin-approved rules, and `DENY` overrides everything.
5. **Authentication & Transport:**
   - Password hashing via Node native `crypto.scrypt` (or Argon2id), HTTP-only `SameSite=Lax` signed/opaque session cookies backed by PostgreSQL + Redis, strict Helmet CSP, and request rate limiting.

---

## 8. Observability, Metering & Reliability

- **Structured Logging:** Pino JSON logs with automatic redaction paths (`*.apiKey`, `*.authorization`, `*.password`, `*.secret`, `*.encryptedSecret`), attaching `traceId`, `workspaceId`, and `provider` to every span.
- **Metering Ledger:** Every completed or aborted stream records actual provider-reported token counts (or clearly flagged byte/tokenizer estimates when a local provider omits counts) into `UsageLedger`.
- **Graceful Shutdown:** Express server drains active HTTP/SSE connections, aborts upstream provider streams cleanly, closes MCP child processes (`stdio` transports), and closes Prisma/Redis pools on `SIGINT`/`SIGTERM`.

---

## 9. Test Strategy

| Layer | Tools | Scope & Rules |
|---|---|---|
| **Unit Tests** | Vitest | Pure domain logic: routing policies, retry/backoff math, SSE frame parsers per provider, AES-256-GCM crypto roundtrip & tamper rejection, artifact block parser, tool permission matcher. |
| **Provider Contract Tests** | Vitest + Recorded Fixture Payloads | Verifies each of the 5 adapters (`openai`, `anthropic`, `gemini`, `openrouter`, `ollama`) against exact vendor SSE/NDJSON response schemas, tool-call chunks, and error status mapping—plus optional live smoke tests gated by real env keys/local Ollama. |
| **Integration Tests** | Vitest + Supertest + **Real Docker PostgreSQL & Redis** | Full HTTP/SSE routes, Prisma migrations, auth/RBAC isolation, encrypted credential CRUD, tool approval pause/resume, usage ledger writes. **Zero fake DB mocks.** |
| **Frontend Component & E2E** | Vitest + Testing Library + Playwright | Keyboard navigation, SSE streaming UI updates, artifact sandbox rendering, provider key setup flow, and live E2E against running API + DB + Redis. |
| **Static & Security Gates** | `tsc --noEmit`, ESLint, `npm audit`, CSP/SSRF unit tests | Must pass at 100% before any phase is marked complete. |

---

## 10. Phased Implementation Plan (Summary)

Full task checklists and verification criteria are maintained in [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md):

- **Phase 0 — Repository, Tooling & Infrastructure Bootstrap:** Initialize Git, `npm` workspaces, TypeScript configs, `docker-compose.yml` (PostgreSQL 16 + Redis 7), `AGENTS.md`, `CHANGELOG.md`, `PROGRESS.md`, and optional REA MCP public-UX evidence study (once Antigravity restarts).
- **Phase 1 — Core Foundation, Database, Auth & Security:** `packages/shared`, `packages/observability`, `prisma/schema.prisma`, migrations, AES-256-GCM credential vault, auth/workspaces, health endpoints.
- **Phase 2 — Multi-Provider Adapters, Model Routing & SSE Engine:** `packages/providers` (all 5 adapters), `packages/routing` (fallback, retries, circuit breaker), `packages/conversations` (branching + SSE relay).
- **Phase 3 — Frontend Workspace UI & Versioned Artifacts (Implemented):** React 19 + Vite + Tailwind CSS v4 + Radix UI workspace (`apps/web`), `packages/artifacts` (`sandbox="allow-scripts"` + `connect-src 'none'` CSP + offline React TSX compiler), additive Projects/Documents/Artifacts PostgreSQL schema & API routes (`/api/v1/projects`, `/api/v1/documents`, `/api/v1/artifacts`), verified via Vitest component/integration tests and live Chromium Playwright E2E suite.
- **Phase 4 — Knowledge Intelligence, Hybrid Retrieval, Project Memory & Production Hardening (Implemented):** `packages/knowledge` (`unpdf` PDF, `jszip`+`mammoth` DOCX, `LocalObjectStorage`, OpenAI/Gemini/Ollama embeddings, Reciprocal Rank Fusion + evaluation), `packages/memory` (project-scoped knowledge lifecycle & secret guard), BullMQ document ingestion worker (`apps/api/src/worker.ts`), additive `pgvector` HNSW + FTS GIN PostgreSQL migrations, hardened artifact sandbox watchdog + bounds, `-94.4%` frontend entry bundle splitting, and non-root multi-stage Docker/Nginx production infrastructure (`docker-compose.prod.yml`).
- **Phase 5 — Tool Permissions, MCP Host & Bounded Agent Platform (Implemented):** `packages/tools` (tool contracts, 4 immutable risk tiers, deny-by-default multi-tier RBAC policies, SHA-256 canonical approval binding, output redaction, FSM engine, 8 built-in tools), `packages/mcp` (`@modelcontextprotocol/sdk` Streamable HTTP + hardened `stdio` host, SSRF/DNS validation, default-deny tool discovery), `packages/agents` (bounded FSM orchestrator, `BigInt` pico-USD budgets, prompt-injection escaping, infinite-loop guard, pause/resume), additive 16-table Prisma migration `20261213084146_add_phase5_tools_mcp_agents`, Express REST/SSE APIs, and `apps/web` Agentic Workspace (`Agents`, `MCP Servers`, `Tools`, `Approvals`).
- **Phase 6 — External Integrations & Multi-Node Scaling:** Cloud KMS/S3 drivers, dedicated external artifact origin hosting, distributed scaling & staging soak validation.
