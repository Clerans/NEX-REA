# Repository & Environment Audit — NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Target Workspace:** `c:\Users\micha\Music\REA\NEXVISION AI`  
**Audit Date:** 2026-12-11  
**Auditor Role:** Principal Engineer  

---

## 1. Executive Summary

This audit inspects the existing `NEXVISION AI` workspace, local Windows development toolchain, installed global/cache dependencies, Git state, and the `Clerans/rea` fork (`https://github.com/Clerans/rea.git`) alongside the locally installed `rea-agents` CLI/MCP runtime.

Key findings:
1. **Clean Greenfield Workspace:** `c:\Users\micha\Music\REA\NEXVISION AI` currently contains **zero files** and is **not initialized as a Git repository**. There is no legacy code, conflicting `package.json`, or existing documentation to migrate or overwrite.
2. **Core Node/Git Runtime Ready; Container Runtime Stopped:** Node.js `v24.23.0`, npm `11.21.3`, Git `2.45.2.windows.1`, and Docker `29.6.2` (`docker-compose.exe`) are installed, **but the Docker Desktop Linux engine daemon is not running** (`//./pipe/dockerDesktopLinuxEngine` unavailable), and `psql` / `redis-cli` / `pnpm` / `yarn` are absent from the host `PATH`.
3. **REA Fork vs. Installed Runtime Drift:** The `Clerans/rea.git` fork (`HEAD` `e590125`) is at version `7.0.0`, while `npx rea-agents setup` installed `rea-agents@7.1.0` from npm into an ephemeral `_npx` cache directory (`C:\Users\micha\AppData\Local\npm-cache\_npx\9b9809298fe40d2c\node_modules\rea-agents`).
4. **REA MCP Registration Aligned, Live Session Restart Pending:** `rea setup` successfully registered `rea` (`REA_MCP_TOOL_CATALOG_PROFILE=full`) across 6 clients including Antigravity (`C:\Users\micha\.gemini\config\mcp_config.json`), and installed the `reverse-engineer-anything` skill (v63, 285 MCP tools). However, **Antigravity has not been restarted**, so REA MCP tools are not yet exposed in the active agent session (`identity.live_server.state: "unknown"`).

---

## 2. Existing Repository Inspection

| Check | Observed State | Notes |
|---|---|---|
| Workspace root (`c:\Users\micha\Music\REA\NEXVISION AI`) | Empty directory (`0` files, `0` subdirectories) | Verified via recursive directory listing before writing audit docs. |
| Parent directory (`c:\Users\micha\Music\REA`) | Contains only `NEXVISION AI` | No sibling checkout of `rea` resides in `c:\Users\micha\Music\REA`. |
| Git status | `fatal: not a git repository (or any of the parent directories): .git` | Git must be initialized cleanly (`git init`) during Phase 0. |
| Existing documentation (`README.md`, `AGENTS.md`, `CHANGELOG.md`, `docs/`) | None present in workspace | Baseline documentation will be established from scratch. |

---

## 3. Development Environment & Installed Dependencies

### 3.1 Host Toolchain Inventory

| Tool / Binary | Status | Version / Path Observed | Implications for NEXVISION AI |
|---|---|---|---|
| **Node.js** | Installed | `v24.23.0` (`C:\Program Files\nodejs\node.exe`) | Satisfies REA's `engines.node` (`^22.23.4 \|\| ^24.22.1 \|\| >=26.12.1`) and modern Express/Prisma/Vite builds. |
| **npm / npx** | Installed | `npm 11.21.3` (`C:\Program Files\nodejs\npm.ps1`) | Matches REA's `packageManager: "npm@11.21.3"`. Standardize NEXVISION AI monorepo on **npm workspaces** to avoid extra package-manager prerequisites. |
| **pnpm / yarn** | Not installed | `NOT FOUND` | Do not assume `pnpm` or `yarn` in scripts or CI unless explicitly installed. |
| **Git / GitHub CLI** | Installed | `git version 2.45.2.windows.1`, `gh` present | Ready for repo initialization, hooks, and PR workflows. |
| **Docker / Docker Compose** | Installed, **Daemon Stopped** | `Docker version 29.6.2, build dfc4efb`, `docker-compose.exe` | `docker info` failed: `open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.` Docker Desktop must be started before DB/Redis bring-up. |
| **PostgreSQL / Redis CLIs** | Not installed natively | `psql`: `NOT FOUND`, `redis-cli`: `NOT FOUND` | PostgreSQL 16+ and Redis 7+ must run in Docker containers; administrative scripts should invoke `docker compose exec` rather than assuming host `psql`. |
| **Python / uv** | Python installed, `uv` absent | `Python 3.13.0rc2`, `uv`: `NOT FOUND` | Relevant only if Python-based REA bridges or auxiliary scripts are needed later. |
| **Java / Android / Native Engines** | Mostly absent | `adb.exe` present; `java`, `javac`, `bun`, `deno`, `ghidraRun`: `NOT FOUND` | Native/Android decompilers for REA (Ghidra/JADX) are unconfigured; web/JS analysis works without them. |

### 3.2 Global npm Packages

Observed via `npm list -g --depth=0` (`C:\Users\micha\AppData\Roaming\npm`):
- `@expo/ngrok@4.1.3`
- `@openai/codex@0.162.1`
- `eas-cli@22.6.0`
- `opencode-ai@1.19.6`

Neither `rea` nor `rea-agents` is installed globally (`Get-Command rea` and `Get-Command rea-agents` returned nothing).

---

## 4. Investigation of `Clerans/rea` Fork & Local REA Installation

### 4.1 Fork Repository State (`https://github.com/Clerans/rea.git`)

A shallow clone into scratch storage verified the following facts from the fork's source and documentation:
- **HEAD Commit:** `e590125` — `feat(website): translate the re: machines teaser`
- **Package Name & Version:** `rea-agents` (`version: "7.0.0"`, `mcpName: "io.github.morluto/rea"`, MIT License)
- **Repository Metadata:** `package.json` still lists `"repository": { "url": "git+https://github.com/morluto/rea.git" }`, `server.json` pins `7.0.0`, and `mcp.json` pins `rea-agents@7.0.0`.
- **Pinned Toolchain:** `.nvmrc` specifies `24.22.1`; `package.json` specifies `"packageManager": "npm@11.21.3"` and `"engines": { "node": "^22.23.4 || ^24.22.1 || >=26.12.1" }`.
- **Source Architecture (`src/`):** Clean hexagonal / dependency-inward TypeScript codebase (`src/domain`, `src/contracts`, `src/application`, `src/composition`, `src/server`, `src/browser`, `src/providers`, `src/process`, `src/platform`).
- **Windows Native Addon Absence in Checkout:** `native/windows/` in the Git checkout contains only `src/` and `README.md` (no prebuilt `.node` binary), whereas the published npm package includes `native/windows/build/rea-windows-x64.node` and `manifest.json`.

### 4.2 Installed `rea-agents@7.1.0` Verification & MCP Diagnostics

Verified via `npx --yes rea-agents doctor --json` and inspection of `C:\Users\micha\.gemini\config\mcp_config.json`:

- **Installed Package Path:** `C:\Users\micha\AppData\Local\npm-cache\_npx\9b9809298fe40d2c\node_modules\rea-agents` (`version: "7.1.0"`)
- **CLI Entrypoint:** `scripts/rea.mjs`
  - Checks `packageJson.engines.node` before importing compiled `dist/` modules.
  - Routes `mcp` (stdio), `mcp --http` (Streamable HTTP via `src/server/http/serveStreamableHttp.ts`), `mcp doctor`, and one-shot CLI commands (`runOneShotCli`).
- **Catalog Identity (`7.1.0`):** `228` CLI commands, `285` MCP tools, `6` MCP prompts; MCP SDK `@modelcontextprotocol/server@2.4.0` / `@modelcontextprotocol/client@2.4.0`.
- **Installed Skill:** `reverse-engineer-anything` v63 (`state: "aligned"`, `installed_tool_count: 285`) installed in:
  - `C:\Users\micha\.agents\skills\reverse-engineer-anything`
  - `C:\Users\micha\.claude\skills\reverse-engineer-anything`
  - `C:\Users\micha\.gemini\config\skills\reverse-engineer-anything`
- **Antigravity MCP Configuration (`C:\Users\micha\.gemini\config\mcp_config.json`):**
  ```json
  "rea": {
    "command": "C:\\Program Files\\nodejs\\node.exe",
    "args": [
      "C:\\Users\\micha\\AppData\\Local\\npm-cache\\_npx\\9b9809298fe40d2c\\node_modules\\rea-agents\\scripts\\rea.mjs",
      "mcp"
    ],
    "env": {
      "REA_MCP_TOOL_CATALOG_PROFILE": "full"
    },
    "timeoutSeconds": 450
  }
  ```
- **Client Registrations (`doctor` output):**
  - `aligned` (6): `antigravity`, `claude_code`, `cline`, `codex`, `copilot_cli`, `opencode`.
  - `unknown` (1): `claude_desktop` (Windows MSIX migrated storage detected at `C:\Users\micha\AppData\Local\Claude-Data\claude_pzs8sxrjxfjjc`; manual verification required if Claude Desktop is used).
- **MCP Instructions Verified from `README.md` & `docs/getting-started/installation.md` / `client-configuration.md`:**
  1. Never run `npx rea-agents` from inside an `rea` source checkout (npm can resolve the local checkout package name instead of the registry). Always run from a trusted directory outside the target project or use `node /abs/path/to/scripts/rea.mjs`.
  2. For Antigravity, setup writes `mcpServers.rea` to `%USERPROFILE%\.gemini\config\mcp_config.json` (and Antigravity also reads `<workspace>/.agents/mcp_config.json`, where workspace entries override user entries). Antigravity uses `timeoutSeconds` (minimum recommended `180`; configured at `450`).
  3. After setup updates `mcp_config.json`, **the client must be restarted** for the MCP server tools to connect (`identity.live_server.state` remains `"unknown"` until restarted and verified with `binary_session`).
  4. For running from the `Clerans/rea` fork checkout instead of npm `7.1.0`, the documented steps are: `npm ci`, `npm run build:cached` (plus Windows native addon build if Windows native UI/process controls are needed), then `node <checkout>/scripts/rea.mjs setup` or `npm link`.

### 4.3 Analysis Provider Readiness (`rea doctor`)

| Provider | Status | Reason / Host Constraint | Impact on NEXVISION AI Work |
|---|---|---|---|
| `ghidra` | Not configured | `GHIDRA_INSTALL_DIR` unset; no Java JDK on `PATH` | None for web/UI/JS investigation; needed only for native binaries. |
| `ida` | Not configured | `REA_IDA_MCP_CONFIG` unset | None for web/UI investigation. |
| `jadx` | Not configured | `REA_JADX_MCP_JAR` unset | None for web/UI investigation. |
| `hopper` | Unsupported | `win32` (macOS/Linux only) | N/A on Windows. |
| `kuna` | Unsupported | Native Windows process-tree ownership unverified (WSL2/macOS/Linux only) | N/A on native Windows. |
| Browser / Web / JS (`capture_browser_scenario`, `analyze_web_bundle`, etc.) | Available in tool catalog | Requires authorized target URL / loopback CDP or Playwright runtime | Primary mechanism for compliant public Claude product/UI pattern study once Antigravity restarts and connects REA MCP. |

---

## 5. Reusable Components & Patterns (from `Clerans/rea`)

Because NEXVISION AI is an independent workspace (and `Clerans/rea` is an MIT-licensed reverse-engineering CLI/MCP suite rather than an AI chat workspace), we **do not copy proprietary assets or bloat NEXVISION AI with reverse-engineering binaries**, but we can directly reuse proven architectural patterns and MCP primitives observed in `Clerans/rea`:

1. **Dependency-Inward Hexagonal Layering (`AGENTS.md`, `src/domain`, `src/contracts`, `src/application`, `src/composition`):**
   - Pure domain types & tagged error algebras (`Result<T, E>`) with zero transport/framework coupling.
   - Explicit composition root wiring provider adapters and application services.
2. **MCP Server/Client Architecture (`@modelcontextprotocol/server` & `client` v2.x, `src/server/createServer.ts`, `src/server/http/serveStreamableHttp.ts`):**
   - Dual-transport support (`stdio` + Streamable HTTP), graceful draining (`DrainingStdioTransport.ts`), request tracking (`RequestTrackingMcpServer.ts`), and progressive/scoped tool catalogs (`ProgressiveToolCatalog.ts`).
3. **Tool Permission & Mutation Boundaries (`src/contracts/toolEffects.ts`, `src/server/externalMutationAdmission.ts`):**
   - Explicit read-only vs. external-mutation classification and pre-execution admission gates—directly informs NEXVISION AI's tool permission model (`auto` / `ask` / `deny`).
4. **Secret Redaction & Bounded Delivery (`src/browser/BrowserScenarioSecrets.ts`, `src/server/ToolResultDelivery.ts`):**
   - Boundary redaction of credentials/tokens and bounded payload sizing with paging instead of silent truncation or unbounded memory growth.
5. **Strict Quality Gates (`package.json` scripts, `knip`, `jscpd`, `vitest`, `oxlint`):**
   - Automated architecture guards, dead-code checks, duplication scans, and schema conformance tests.

---

## 6. Technical Debt, Conflicts & Risks Matrix

| ID | Category | Severity | Description & Evidence | Mitigation |
|---|---|---|---|---|
| **R-01** | Runtime / MCP | **High** | **Ephemeral `_npx` cache binding:** `mcp_config.json` points to `npm-cache\_npx\9b9809298fe40d2c\...`. Clearing npm's `_npx` cache breaks `rea` across all 6 configured agents. | Install `rea-agents@7.1.0` globally (`npm i -g rea-agents@7.1.0`) or build from `Clerans/rea` in a stable directory, then re-run `rea setup` to bind durable paths. |
| **R-02** | Source / Version Drift | **Medium** | **`Clerans/rea` fork (v7.0.0) lags npm `rea-agents` (v7.1.0)** and lacks prebuilt `native/windows/build/rea-windows-x64.node`. | Keep `rea-agents@7.1.0` for MCP/CLI execution or rebase `Clerans/rea` onto upstream `v7.1.0` before running from source. |
| **R-03** | Session Blocker | **High** | **REA MCP not connected in active Antigravity session** (`live_server.state: unknown`) until Antigravity restarts. | Restart Antigravity before conducting the public Claude UI/behavior investigation through REA MCP. |
| **R-04** | Infrastructure | **High** | **Docker daemon is stopped** and host lacks native `psql` / `redis-cli`. PostgreSQL & Redis cannot start yet. | Start Docker Desktop (`dockerDesktopLinuxEngine`) before Phase 1 database bring-up; run DB/Redis commands via `docker compose exec`. |
| **R-05** | Toolchain | **Medium** | **Experimental TS 7 (`typescript@7.0.2`) in REA fork** vs. production web ecosystem (React 19, Vite, Prisma, shadcn/ui). | Pin NEXVISION AI to stable **TypeScript 5.8/5.9** and **npm workspaces** (`npm 11.21.3`) to avoid Vite/Prisma/tooling breakage. |
| **R-06** | OS / Pathing | **Medium** | **Space in workspace path** (`c:\Users\micha\Music\REA\NEXVISION AI`) and Windows CRLF/symlink nuances. | Enforce `.gitattributes` (`eol=lf`), quote all paths in scripts/Dockerfiles, and avoid workspace symlinks that break Windows Docker mounts. |
| **R-07** | Client Conflict | **Low** | **Claude Desktop `unknown` registration** due to migrated MSIX storage (`Claude_pzs8sxrjxfjjc`). | Do not auto-modify Claude Desktop; verify active config manually only if needed. |
| **R-08** | Legal / Compliance | **Critical** | **Public product investigation boundaries:** Investigating Claude UI/behavior via REA must never bypass auth/CAPTCHA/Cloudflare Turnstile, scrape private endpoints, or copy proprietary brand assets/code. | Restrict REA browser observation strictly to unauthenticated public documentation/landing surfaces; design NEXVISION AI with original brand identity, components, and clean-room code. |

---

## 7. Audit Conclusion & Readiness Gate

The `NEXVISION AI` repository is confirmed to be a clean greenfield workspace with zero conflicting code. Before beginning Phase 1 implementation:
1. **Approve `docs/ARCHITECTURE.md` and `docs/IMPLEMENTATION_PLAN.md`.**
2. **Start Docker Desktop** (required for PostgreSQL + Redis).
3. **Restart Antigravity** (required to activate the `rea` MCP server for the public Claude UX/behavior evidence pass, if desired prior to UI buildout).
4. **Initialize Git** (`git init`) and scaffold Phase 0 workspace/documentation (`AGENTS.md`, `CHANGELOG.md`, `PROGRESS.md`, `docker-compose.yml`).
