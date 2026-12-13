# NEXVISION AI — Phase 5 System Architecture

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-13  
**Scope:** Secure Tool Permissions, MCP Host & Bounded Agent Orchestration

---

## 1. Core Security Invariant

> **The AI model proposes. NEXVISION AI authorizes. The execution engine enforces. The audit system records. The user remains in control.**

No LLM output—text, tool call arguments, retrieved RAG chunks, project memory, or external MCP tool responses—can declare permissions, upgrade budgets, register arbitrary servers, or bypass human approval gates.

---

## 2. Package Architecture & Dependency Graph

Dependencies strictly flow inward per `AGENTS.md`:

```text
  packages/shared (crypto, SSRF, Result) ◄── packages/observability (Pino, redaction, health)
         ▲                                          ▲
         ├────────────── packages/tools ────────────┤
         │                    ▲                     │
         ├─────────── packages/mcp ─────────────────┤
         │                    ▲                     │
         └────────── packages/agents ───────────────┴── (also depends on providers, routing, conversations)
                              ▲
                              │
                 apps/api (Prisma/PG, Redis, BullMQ, Express HTTP/SSE)
                              ▲
                 apps/web (React 19 lazy routes & SSE client)
```

- **`packages/tools`**: Pure domain engine (zero Prisma/Express imports). Defines `ToolDefinition`, Zod input/output validator, 4 risk levels (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`), deny-by-default multi-tier policy evaluator (Organization > Workspace > Project > User), SHA-256 canonical approval payload binder, secret redactor, centralized `ToolExecutionEngine` lifecycle FSM, and 8 built-in read-only tools operating via clean handler port interfaces.
- **`packages/mcp`**: Standards-compliant MCP host wrapping `@modelcontextprotocol/sdk` (`Client`, `StreamableHTTPClientTransport`, `StdioClientTransport`). Enforces SSRF IP-pinning & size/timeout limits on HTTP requests, allowlisted non-shell execution on `stdio`, strict JSON-schema structural sanitization (anti-DoS / anti-prototype-pollution), and default-deny registration for discovered tools.
- **`packages/agents`**: Finite-state bounded orchestrator (`CREATED → PLANNING → RUNNING → WAITING_FOR_APPROVAL | WAITING_FOR_TOOL → COMPLETED | FAILED | CANCELLED | TIMED_OUT | BUDGET_EXCEEDED`), centralized `AgentBudgetTracker`, structural prompt-injection data isolation, and idempotent restart recovery.

---

## 3. Trust Boundaries & Execution Sequence

### Tool Execution Pipeline
1. **Identity & Tenant Binding:** Session cookie / Bearer JWT resolves `{ userId, sessionId, workspaceId, organizationId }`. Model-supplied identity arguments are ignored or verified against caller scope.
2. **RBAC + Policy Evaluation:** `evaluateToolPermission` checks RBAC (`tool:execute`), Org override (`denylist` / disabled / raised risk), Workspace allow/deny rules, Project constraints, and risk tier defaults (`LOW` auto-permitted if enabled, `MEDIUM` configurable, `HIGH`/`CRITICAL` require explicit `ToolApproval`).
3. **Approval Binding (if `ASK`):** Persists canonical request hash `SHA256(canonicalJson({ toolId, mcpServerId, args, workspaceId, userId, agentRunId, policyVersion }))` with `expiresAt`. Model execution pauses cleanly (`WAITING_FOR_APPROVAL`).
4. **Approval Verification:** Authenticated user with `approval:decide` approves/rejects exact payload. Before execution begins, engine verifies `status === PENDING`, non-expiration, re-checks RBAC + policy, verifies hash matches unchanged payload, consumes approval atomically (`APPROVED`), and transitions execution `AUTHORIZED → QUEUED → RUNNING`.
5. **Untrusted Output Handling:** Tool output is truncated (`maxOutputBytes`), validated against declared output constraints, stripped of sensitive patterns, logged in `ToolExecution` / `AuditLog`, and passed back to the model strictly marked inside `<untrusted_tool_output>` delimiters.

---

## 4. Production Process Separation

- **API Process (`apps/api`):** Handles HTTP/SSE endpoints, enqueues BullMQ jobs, enforces RBAC/rate limits, serves event streams (`Last-Event-ID`). Never runs untrusted `stdio` subprocesses in-process when separated in production.
- **Worker Process (`apps/api/worker.ts`):** Consumes `nexvision-document-ingestion`, `nexvision-tool-executions`, and `nexvision-agent-runs` queues in non-root worker containers with bounded concurrency and memory limits (`NODE_OPTIONS=--max-old-space-size=1024`).
