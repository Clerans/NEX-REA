# NEXVISION AI — Phase 5 Security Verification & Hardening Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** December 13, 2026  
**Scope:** Tool Registry & Permissions (`@nexvision/tools`), MCP Host (`@nexvision/mcp`), Human-in-the-Loop Approvals, Bounded Agent Loop (`@nexvision/agents`), PostgreSQL/Redis Isolation, and Dependency Audit

---

## 1. Executive Security Summary

Phase 5 enforces a strict **platform-as-gatekeeper** architecture: AI models can *propose* tool invocations, but only trusted server-side policy evaluation, cryptographic approval verification, and tenant-authorized persistence decide whether an operation executes.

- **Deny-by-default authorization** across tools and discovered external MCP servers (`DENY` default for newly discovered MCP tools; non-downgradable `ToolRiskLevel` floors: `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`).
- **SHA-256 canonical request integrity binding** on every `ToolApproval` record (`workspaceId`, `agentRunId`, `userId`, `toolId`, `mcpServerId`, `canonicalArgs`, `policyVersion`) so argument tampering or cross-workspace replay immediately fails closed.
- **SSRF & process hardening for MCP transports:** `createSsrfSafeFetch` blocks private/link-local/metadata IPs, DNS rebinding, and cross-host redirects on HTTP transports; `stdio` execution is disabled by default in production (`ENABLE_STDIO_MCP=false`), rejects shell metacharacters/interpreters, restricts `env`, caps output size (`262144` bytes default), and uses `shell: false`.
- **Prompt-injection boundary enforcement:** Retrieved knowledge chunks and external MCP/tool outputs are wrapped cleanly in escaped XML-style untrusted boundaries (`wrapUntrustedKnowledge`, `wrapUntrustedToolOutput`) and explicitly separated from system policy instructions.
- **Production fail-closed startup:** Verified in live `docker-compose.prod.yml` smoke run that `apps/api/src/config/env.ts` blocks `NODE_ENV=production` startup when `NEXVISION_MASTER_KEY` uses the development placeholder (`Error: NEXVISION_MASTER_KEY cannot use the development placeholder in production.`).

---

## 2. Threat Controls by Component

| Area | Control Implemented | Source Location |
|---|---|---|
| **Tool Classification & Policy** | 4 immutable risk levels (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`); org/admin policies override workspace user overrides (`DENY` cannot be overridden downward); schema prototype/type checks. | `packages/tools/src/policy.ts`, `packages/tools/src/validation.ts` |
| **Output Sanitization** | Redacts credentials/bearer tokens/API keys from tool results and truncates oversized payloads (`maxOutputBytes`) before persistence or model re-injection. | `packages/tools/src/validation.ts`, `packages/tools/src/engine.ts` |
| **MCP HTTP SSRF Defense** | Explicit endpoint allowlists (`ALLOWED_MCP_HTTP_HOSTS`), DNS resolution validation blocking RFC1918/loopback/link-local/169.254.169.254 metadata IPs, redirect revalidation, response size & timeout bounds. | `packages/mcp/src/security.ts`, `packages/shared/src/security/ssrfFetch.ts` |
| **MCP Stdio Isolation** | Disabled in `docker-compose.prod.yml` (`ENABLE_STDIO_MCP=false`); explicit command allowlist (`ALLOWED_STDIO_COMMANDS`), banned shell interpreters & metacharacters, minimal sanitized `env`. | `packages/mcp/src/security.ts`, `apps/api/src/config/env.ts` |
| **MCP Schema Hygiene** | Untrusted JSON schemas and tool descriptions from external MCP servers are validated/normalized (`normalizeDiscoveredMcpTool`), assigning `CRITICAL` risk to destructive keywords (`delete`, `destroy`, `drop`, `exec`, `shell`, `sudo`, `transfer`, `pay`, `shutdown` or `destructiveHint: true`). | `packages/mcp/src/security.ts` |
| **Approval Cryptographic Binding** | Canonical deterministic SHA-256 `requestHash` verified prior to execution (`verifyApprovalRequestHash`); checks `PENDING -> APPROVED`, non-expiration (`expiresAt`), non-replay, and user RBAC at approval time. | `packages/tools/src/policy.ts`, `apps/api/src/routes/approvals.ts`, `apps/api/src/agents/agentPlatformService.ts` |
| **Bounded Agent Execution** | Finite-state machine (`CREATED`..`BUDGET_EXCEEDED`/`CANCELLED`), hard step/tool-call/model-call/token/`BigInt` pico-USD/runtime limits, infinite identical-call breaker (`>= 3`), and Redis-persisted run state & idempotency keys. | `packages/agents/src/fsm.ts`, `packages/agents/src/budget.ts`, `packages/agents/src/orchestrator.ts` |
| **Secret Vault Integration** | MCP auth credentials encrypted via `EnvelopeVault` (`AES-256-GCM`) into `mcp_server_credentials`; masked `keyMask` only in API DTOs (`formatServerDto`). | `apps/api/src/agents/agentPlatformService.ts`, `apps/api/src/routes/mcp.ts` |
| **RBAC & Tenant Isolation** | All endpoints enforce `resolveWorkspaceAccess` / `assertPermission` for permissions (`agent:read`, `agent:run`, `agent:cancel`, `tool:read`, `tool:manage`, `approval:decide`, `mcp:read`, `mcp:manage`, `mcp:connect`) and project ownership checks. | `apps/api/src/rbac/policy.ts`, `apps/api/src/db/seed.ts`, `apps/api/src/routes/{agents,mcp,tools,approvals}.ts` |

---

## 3. Automated Security Verification

1. **Tool Policy, Integrity & Engine Unit Suite (`packages/tools/src/tools.test.ts`):**
   - Verifies non-downgradable risk hierarchy, admin override enforcement, SHA-256 approval hash detection of modified arguments, secret output redaction, and tool timeout enforcement.
2. **MCP Security & Transport Unit Suite (`packages/mcp/src/mcp.test.ts`):**
   - Verifies SSRF blocking on private/loopback HTTP endpoints, shell metacharacter / unallowlisted binary rejection on `stdio`, Streamable HTTP + stdio tool discovery defaulting tools to `DENY`.
3. **Agent FSM & Prompt Boundary Unit Suite (`packages/agents/src/agents.test.ts`):**
   - Verifies budget exhaustion transitions, infinite-loop breaker, prompt-injection escaping, and pause/resume around `WAITING_FOR_APPROVAL`.
4. **PostgreSQL & Redis Phase 5 Security Integration Suite (`apps/api/src/integration/phase5-security.integration.test.ts`):**
   - Tests cross-tenant isolation across workspaces, SSRF HTTP server rejection, unprivileged `VIEWER` denial on policy/approval/MCP mutations, cryptographic approval tampering rejection, expired approval rejection, duplicate approval replay defense, budget cap enforcement, and idempotent deduplication.
5. **Chromium Full-Stack E2E Journeys (`apps/web/e2e/phase5-e2e.ts`):**
   - Exercises all 10 Phase 5 journeys including live MCP connect & default-deny registration, approval tampering denial, rejection preventing tool execution, budget termination, cancellation, and cross-workspace isolation.

---

## 4. Dependency Security Audit

Executed `npm audit --omit=dev` and full `npm audit` after `@modelcontextprotocol/sdk@^1.32.2` installation:

- **Phase 5 Additions (`@modelcontextprotocol/sdk`):** **0** high or critical vulnerabilities introduced.
- **Pre-Existing Upstream Advisory (Unchanged from Phase 4):**
  - Package chain: `effect <=3.22.0` → `@prisma/config >=6.13.0-dev.1` → `prisma >=6.13.0-dev.1` (3 high severity findings for `GHSA-7589-6fvf-x4pw`, ReDoS in `Schema.TemplateLiteral`).
  - **Assessment:** CLI/build-time config tooling (`prisma@7.10.1`), not part of Express HTTP or untrusted user input parsing. `npm audit fix --force` proposes downgrading to breaking `prisma@6.12.0` and was intentionally not forced.
- **Critical vulnerabilities:** **0**.

---

## 5. Production Security Gates & Release Blockers

The following operational configuration gates remain mandatory before internet-facing SaaS launch:

1. **Keep `ENABLE_STDIO_MCP=false` on shared multi-tenant hosts:** Production `docker-compose.prod.yml` sets `ENABLE_STDIO_MCP=${ENABLE_STDIO_MCP:-false}`. Only enable `stdio` inside dedicated single-tenant container sandboxes with an explicit `ALLOWED_STDIO_COMMANDS` allowlist.
2. **Dedicated Artifact Sandbox Origin:** Set `VITE_ARTIFACT_SANDBOX_ORIGIN` at web image build time if cross-process Chromium Site Isolation is required for untrusted HTML/React artifacts.
3. **Production KMS / Secrets & TLS:** Supply high-entropy CSPRNG `NEXVISION_MASTER_KEY` and `SESSION_SECRET`, enforce HTTPS termination at the ingress load balancer (`Secure` cookies), and set explicit `ALLOWED_MCP_HTTP_HOSTS` allowlists if strict egress scoping is required.
4. **Live Provider Verification:** No cloud provider API keys or Ollama daemon were active in this test environment; live provider tests stay cleanly skipped until keys are supplied in a credentialed staging pipeline.
