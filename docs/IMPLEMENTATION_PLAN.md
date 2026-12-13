# NEXVISION AI — Phased Implementation Plan

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Companion Documents:** [REPOSITORY_AUDIT.md](./REPOSITORY_AUDIT.md) | [ARCHITECTURE.md](./ARCHITECTURE.md)  

Implementation will proceed strictly phase-by-phase. No phase is marked complete until its automated tests and runtime verification gates pass against real services (no mocked production databases or fake provider success stubs).

---

## Phase 0 — Repository, Governance & Infrastructure Bootstrap
**Prerequisites:** Start Docker Desktop (`dockerDesktopLinuxEngine`); restart Antigravity if running the REA MCP public Claude UX investigation prior to UI work.

### Deliverables
1. Initialize Git (`git init`), `.gitignore`, `.gitattributes` (`eol=lf`), `.editorconfig`, `.env.example`.
2. Root `package.json` configured for **npm workspaces** (`apps/*`, `packages/*`), TypeScript `5.8/5.9` base config (`tsconfig.base.json`), ESLint/Prettier config, and Vitest workspace config.
3. `docker-compose.yml` for **PostgreSQL 16** and **Redis 7** with healthchecks and named volumes.
4. Governance files: `AGENTS.md`, `CHANGELOG.md`, `PROGRESS.md`.
5. *(When REA MCP is active post-restart)*: Public-surface Claude UX/behavior observation log (`docs/REA_PUBLIC_UI_EVIDENCE.md`) strictly documenting publicly accessible patterns and limitations without bypassing auth/anti-bot controls.

### Exit Gate
- `docker compose up -d postgres redis` healthy.
- `npm run typecheck` and `npm test` execute cleanly across workspace skeleton.

---

## Phase 1 — Core Foundation, Database Schema, Auth & Encrypted Vault
### Deliverables
1. `packages/shared`: Result/Error algebra, Zod schemas, SSE event contracts, pagination & ID utilities.
2. `packages/observability`: Pino structured logger with secret redaction, request `traceId` middleware, timing helpers.
3. `prisma/schema.prisma` + initial SQL migration covering `User`, `Session`, `Workspace`, `WorkspaceMember`, `ProviderCredential`, `AuditLog`, and remaining core tables.
4. Security services: `scrypt` password hashing, session management, workspace RBAC middleware, and **AES-256-GCM envelope encryption** for `ProviderCredential` + SSRF URL validator.
5. `apps/api`: Express bootstrap, Helmet/CORS/rate-limiting (Redis), `/api/v1/health/live`, `/api/v1/health/ready`, auth routes, and provider credential CRUD routes.

### Exit Gate
- Prisma migrations apply cleanly to real Docker PostgreSQL.
- Unit tests verify AES-256-GCM encryption, tamper rejection, SSRF IP blocking, and auth hashing.
- Integration tests verify register/login, workspace isolation, and write-only masked key responses (`sk-...xxxx`) against real PostgreSQL & Redis.

---

## Phase 2 — Multi-Provider Adapters, Model Routing & SSE Conversations
### Deliverables
1. `packages/providers`: Real HTTP/streaming adapters for:
   - **OpenAI** (Chat Completions / Responses streaming, tool calls, usage)
   - **Anthropic** (Messages API SSE, thinking blocks, tool_use, usage)
   - **Google Gemini** (`generateContent` / `streamGenerateContent` SSE, tool calls, usage)
   - **OpenRouter** (OpenAI-compatible API + OpenRouter headers & model catalog)
   - **Ollama** (local `/api/chat` & `/api/tags`, configurable validated base URL)
2. `packages/routing`: Model registry, capability filtering, explicit/fallback routing, exponential-backoff retries, Redis circuit breaker.
3. `packages/conversations`: Conversation CRUD, parent-child branching message trees, SSE streaming orchestrator with `AbortController` cancellation and `/stop` endpoint.

### Exit Gate
- Provider contract tests pass for all 5 adapters (stream parsing, tool calls, error normalization, abort handling).
- Integration tests verify SSE event ordering (`message.start` -> `content.delta` -> `usage.recorded` -> `message.done`), mid-stream cancellation, and fallback routing on simulated upstream 503.
- Live smoke verification against any configured local/API provider (e.g., Ollama if running) documented with exact pass/skip scope.

---

## Phase 3 — Frontend Workspace UI & Versioned Artifacts
### Deliverables
1. `apps/web`: React 19 + Vite + Tailwind CSS + `shadcn/ui` application shell:
   - Collapsible sidebar (conversations, projects, search, workspace switcher)
   - Model & provider selector with capability badges
   - Streaming chat thread (Markdown, syntax-highlighted code blocks, collapsible reasoning/thinking blocks, branch navigation, stop/regenerate/edit)
   - Split-pane **Artifacts Drawer** (`packages/artifacts` parser + `Artifact` / `ArtifactVersion` APIs)
   - **Sandboxed Artifact Renderer** (`iframe sandbox="allow-scripts"` without `allow-same-origin` for HTML/SVG/Mermaid/code preview + version diff/switcher)
   - Provider Key & Routing Settings view (add/test/delete keys, live `/verify` status)
2. Accessibility pass (keyboard shortcuts, ARIA roles, contrast check).

### Exit Gate
- Frontend builds cleanly (`vite build`) with zero TypeScript errors.
- Component tests + Playwright E2E verify login, conversation creation, live SSE token streaming, artifact side-pane rendering, and sandbox isolation.

---

## Phase 4 — Projects, Knowledge Retrieval, Memory & Usage Metering
### Deliverables
1. `packages/projects`: Project CRUD, custom system instructions, file upload pipeline (size/MIME checks, text extraction, chunking, PostgreSQL `tsvector` search index), prompt citation injection.
2. `packages/memory`: User-scoped and project-scoped memory CRUD, toggle active/inactive, provenance links, context injection budget.
3. Usage Metering & Cost Ledger: `UsageLedger` persistence on every run + `/api/v1/workspaces/:wid/usage` API + frontend usage/cost analytics view.

### Exit Gate
- Integration tests verify project file upload -> chunk indexing -> retrieval citation in prompt assembly, memory scoping/isolation, and accurate `UsageLedger` token/latency rows.
- E2E test verifies creating a project, uploading a file, asking a question grounded in that file, and viewing recorded usage.

---

## Phase 5 — Tool Permissions, MCP Host & Bounded Agent Loop
### Deliverables
1. `packages/tools`: Built-in safe tool registry + pattern-based permission engine (`AUTO` / `ASK` / `DENY`) + `ToolInvocation` approval state machine.
2. `packages/mcp`: Official `@modelcontextprotocol/sdk` host supporting **Streamable HTTP** and guarded **`stdio`** servers, tool discovery, namespace isolation (`mcp.<server>.<tool>`), bounded output size, and `test` health endpoint.
3. `packages/agents`: Multi-step tool-calling agent loop with `maxSteps`, token/USD budget caps, interactive pause/resume on `tool.approval_required`, and abort handling.
4. Frontend UI: MCP server manager, tool permission rule matrix, interactive tool-approval cards in chat, and agent step timeline.

### Exit Gate
- Integration tests verify `ASK` pause -> Redis pub/sub wake on `POST /api/v1/tool-approvals/:id` -> tool execution -> continuation, plus `DENY` enforcement and `maxSteps` termination.
- Real MCP test against a real local MCP server process (`stdio` and/or Streamable HTTP) verifies end-to-end tool discovery and invocation.

---

## Phase 6 — Production Hardening, Dockerization & Final Verification
### Deliverables
1. Production multi-stage `Dockerfile.api` and `Dockerfile.web` (with Nginx/reverse proxy config and strict CSP headers) + `docker-compose.prod.yml`.
2. Security audit verification: secret redaction across logs, SSRF boundary suite, iframe sandbox check, rate-limiter tests, `npm audit` review.
3. Full E2E Playwright regression suite against the containerized stack.
4. Final updates to `README.md`, `AGENTS.md`, `CHANGELOG.md`, `PROGRESS.md`, and `docs/ARCHITECTURE.md`.

### Exit Gate
- Full `docker compose up --build` stack boots healthy.
- All unit, contract, integration, and E2E suites pass after the final edit with zero skipped assertions on core guarantees.
