# AGENTS.md — NEXVISION AI Engineering Guidelines

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Workspace:** `NEXVISION AI`  

## 1. Core Principles
- **Clean-Room & Independent:** NEXVISION AI is an original multi-provider AI workspace. Never copy proprietary assets, source code, or bypass access controls/anti-bot checks.
- **No Fake Implementations:** Never stub production integrations (databases, Redis, encryption, provider adapters, MCP transports, or SSE streaming) with mock success responses.
- **Verify Before Marking Complete:** Every phase or feature requires passing automated tests (`npm run typecheck`, `npm test`, and integration/E2E tests where applicable) after the final edit.
- **Maintain Documentation:** Keep `docs/ARCHITECTURE.md`, `docs/IMPLEMENTATION_PLAN.md`, `CHANGELOG.md`, and `PROGRESS.md` synchronized with implemented code.

## 2. Architecture Boundaries
- Dependencies flow inward:
  - `packages/shared` and `packages/observability` have zero internal package dependencies.
  - Domain packages (`providers`, `routing`, `conversations`, `projects`, `artifacts`, `memory`, `tools`, `mcp`, `agents`) depend only on `shared`, `observability`, and port interfaces.
  - `apps/api` is the composition root wiring Prisma/PostgreSQL, Redis, encryption, and Express HTTP/SSE routes.
  - `apps/web` is the React 19 + Vite + Tailwind CSS + shadcn/ui client.
- Keep `provider` API keys encrypted at rest (`AES-256-GCM`) and decrypted strictly in memory at dispatch time. Never return raw keys or log secrets.

## 3. Local Development Commands
- Start PostgreSQL & Redis: `docker compose up -d postgres redis`
- Install dependencies: `npm install`
- Typecheck all workspaces: `npm run typecheck`
- Run tests: `npm test`
- Run lint: `npm run lint`

## 4. Windows Path & Git Hygiene
- Workspace path contains a space (`NEXVISION AI`). Always quote paths in scripts, npm scripts, and Docker configurations.
- Line endings are normalized to LF via `.gitattributes` for code and config files.
