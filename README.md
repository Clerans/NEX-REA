# NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
Independent, self-hostable, multi-provider conversational AI workspace engineered as a modular TypeScript monorepo.

---

## Architecture & Packages

- **`apps/api`**: Express 5 HTTP/SSE server, Prisma ORM 7.10.1 (`PostgreSQL 16` + `pgvector`), Redis 7 rate limits/circuit-breakers/SSE streams, BullMQ worker runtime (`worker.ts`), encrypted provider vault, auth, and RBAC.
- **`apps/web`**: React 19 + Vite 8 + Tailwind CSS v4 + Radix UI client with route/component code splitting, HTTP-only cookie sessions, live SSE streaming (`Last-Event-ID` reconnect + cancellation), Projects, Documents & Citations, Project Memory, Sandboxed Artifacts (`ArtifactWorkspace`), Model Hub, and Usage Analytics.
- **`packages/shared`**: `Result`/`AppError` algebra, `scrypt` password hashing, `AES-256-GCM` envelope encryption, SSRF URL & IP-pinned fetch defense.
- **`packages/observability`**: Pino structured JSON logging with secret redaction, correlation IDs, normalized HTTP errors, and `/health/*` checks.
- **`packages/providers`**: Canonical `AIProviderAdapter` and independent adapters for **OpenAI**, **Anthropic**, **Google Gemini**, **OpenRouter**, and **Ollama**.
- **`packages/routing`**: Model catalog, automatic capability/cost/latency routing, organization policies, privacy-boundary fallback enforcement, and Redis circuit breakers.
- **`packages/conversations`**: Tree-structured branching threads, SSE frame emitter, and immutable `BigInt` pico-USD usage metering.
- **`packages/artifacts`**: Artifact parser (`<nvArtifact>` & fenced code), XSS/HTML sanitizer, strict CSP opaque-origin sandbox, offline React TSX compiler (`sucrase`), parent watchdog & render-loop protection.
- **`packages/knowledge`**: Magic-byte & OOXML security validator, async page-aware PDF (`unpdf`) & DOCX (`jszip`+`mammoth`) extraction, `LocalObjectStorage`, `OpenAI`/`Gemini`/`Ollama` embedding providers, Reciprocal Rank Fusion hybrid search, and retrieval evaluation metrics.
- **`packages/memory`**: Project-scoped memory lifecycle (`USER_FACT`, `PROJECT_INSTRUCTION`, `DOCUMENT_KNOWLEDGE`, `CONVERSATION_SUMMARY`, `PROJECT_PREFERENCE`), secret-leak guard, expiration filtering, and selective prompt injection.
- **`packages/tools`**: Provider-independent tool registry, 4 immutable risk tiers, deny-by-default multi-tier policy evaluator, canonical SHA-256 approval binding, output redaction, FSM execution engine, and 8 built-in tools.
- **`packages/mcp`**: Standards-compliant MCP client host (`@modelcontextprotocol/sdk@1.32.2`) supporting Streamable HTTP (with SSRF defense) and hardened allowlisted `stdio` transports, untrusted schema hygiene, and default-deny tool registration.
- **`packages/agents`**: Bounded multi-step agent FSM orchestrator, `SupervisorCoordinator` multi-agent delegation, `SharedBudgetCoordinator` `BigInt` pico-USD budget tracker, prompt-injection boundaries, infinite-loop guard, and human approval pause/resume.
- **`packages/agent-profiles`**: Specialist agent profiles (6 built-in roles), immutable versioning, and strict permission/budget intersection.
- **`packages/browser`**: Isolated Playwright headless Chromium research runner with SSRF/DNS interception, blocked downloads, and evidence citation extraction.
- **`packages/coding`**: Authorized repository inspection, `shell: false` allowlisted verification commands, unified diff generation, and human-approved patch application.
- **`packages/workflows`**: Kahn DAG-validated workflow execution engine, bounded loops, and timezone-aware cron/recurring schedule calculation.
- **`packages/billing`**: Provider-independent SaaS subscription lifecycle FSM, configurable 6-tier plan catalog, server-side entitlement engine, `BigInt` minor-unit invoice/tax/refund/reconciliation logic, and HMAC-SHA256 webhook verification.

---

## Local Development Quickstart

### Prerequisites
- Node.js `>=22.22.0`
- Docker & Docker Compose

### Setup & Start

1. Copy `.env.example` to `.env` and fill required secrets (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
2. Start local `pgvector` PostgreSQL (`localhost:5434`) and Redis (`localhost:6380`):
   ```bash
   npm run db:up
   ```
3. Install dependencies, apply migrations, and build:
   ```bash
   npm install
   npm run db:generate
   npm run db:migrate
   npm run build
   ```
4. Start API server (with inline worker in dev) and Vite frontend:
   ```bash
   npm run dev --workspace=@nexvision/api
   npm run dev --workspace=@nexvision/web
   ```

---

## Testing & Verification

| Check | Command |
|---|---|
| Workspace Typecheck | `npm run typecheck` |
| Full Build | `npm run build` |
| Unit & Integration Suite | `npm test` |
| Opt-In Live Provider Checks | `OPENAI_API_KEY=... npx vitest run apps/api/src/integration/real-providers.test.ts` |
| Phase 3 Playwright E2E | `npx tsx apps/web/e2e/phase3-e2e.ts` |
| Phase 4 Playwright E2E (Journeys 1–6) | `npx tsx apps/web/e2e/phase4-e2e.ts` |
| Phase 4 Prod Docker E2E (Journey 7) | Set `POSTGRES_PASSWORD`, `NEXVISION_MASTER_KEY`, `SESSION_SECRET`, then run `docker compose -f docker-compose.prod.yml up -d --wait && npx tsx apps/web/e2e/phase4-prod-smoke.ts` |
| Phase 5 Playwright E2E (10 Journeys) | `npx tsx apps/web/e2e/phase5-e2e.ts` |
| Phase 6 Playwright E2E (11 Journeys) | `npx tsx apps/web/e2e/phase6-e2e.ts` |

---

## Production Docker Deployment

`docker-compose.prod.yml` builds and orchestrates non-root production containers:
- `postgres`: `pgvector/pgvector:pg16` with persistent volume & healthcheck
- `redis`: `redis:7-alpine` (`appendonly yes`)
- `migrate`: one-shot `prisma migrate deploy` migrator
- `worker`: standalone BullMQ document ingestion & embedding worker with Redis heartbeat
- `api`: production Express API (`ENABLE_INLINE_WORKER=false`, `REQUIRE_WORKER_HEALTH=true`)
- `web`: `nginxinc/nginx-unprivileged` serving gzipped SPA assets with SSE-compatible (`proxy_buffering off`) `/api/` proxy and security headers

> **Production Security Notes:** Always set unique CSPRNG `NEXVISION_MASTER_KEY` and `SESSION_SECRET`, serve behind TLS (`https://...`), keep `ALLOW_LOCAL_PROVIDER_URLS=false` unless internal Ollama is intended, and set `VITE_ARTIFACT_SANDBOX_ORIGIN` at web build time if OS process-isolated multi-tenant artifact previews are required.

---

## Key Documentation
- [AGENTS.md](./AGENTS.md)
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- [docs/SECURITY.md](./docs/SECURITY.md)
- [docs/MIGRATIONS.md](./docs/MIGRATIONS.md)
- [PROGRESS.md](./PROGRESS.md)
- [CHANGELOG.md](./CHANGELOG.md)
