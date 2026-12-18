# NEXVISION AI — Phase 6 System Architecture

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** December 13, 2026

---

## 1. Architectural Principle

> **Agents collaborate. The orchestrator coordinates. The policy engine authorizes. The execution engine enforces. Humans retain control.**

Phase 6 extends the existing TypeScript modular monolith without introducing microservices. Heavy or untrusted workloads (document parsing, long-running agent runs, Playwright browser research, allowlisted coding execution, workflow DAG execution, and cron scheduling) run inside the isolated `nexvision-worker` process (`apps/api/src/worker.ts`) backed by BullMQ + Redis 7 + PostgreSQL 16.

---

## 2. Package Dependency Graph

```
packages/shared & packages/observability  (0 internal deps)
        │
        ├── packages/providers, packages/routing, packages/conversations
        ├── packages/knowledge, packages/memory, packages/artifacts
        ├── packages/tools  (Risk tiers, Policy intersection, SHA-256 approvals, Execution FSM)
        ├── packages/mcp    (Streamable HTTP + hardened stdio MCP host)
        ├── packages/agent-profiles  (Specialist contracts, 6 built-in profiles, permission intersection)
        ├── packages/browser         (SSRF-guarded Playwright research runner & evidence extractor)
        ├── packages/coding          (Isolated repo worktree/copy, allowlisted runner, diff/patch)
        ├── packages/workflows       (DAG + bounded-loop validator & execution engine)
        └── packages/agents          (Single-agent + Supervisor multi-agent FSM, shared BigInt budgets)
                │
                ├── apps/api         (Express 5 REST/SSE + RBAC + Prisma persistence + BullMQ queues)
                └── apps/web         (React 19 code-split Agent Studio, Research, Coding, Workflows, Schedules)
```

---

## 3. Core Subsystem Designs

### 3.1 Specialist Agent Profiles (`packages/agent-profiles`)
- **Built-in Roles:** `Research Agent`, `Software Engineering Agent`, `Data Analysis Agent`, `Documentation Agent`, `Business Analyst Agent`, `Workflow Agent`.
- **Permission Intersection Law:** Effective permissions are strictly `Platform ∩ Organization ∩ Workspace ∩ User ∩ Profile ∩ Tool`. A profile can narrow allowed tools, providers, MCP servers, or lower budgets, but can **never** elevate risk ceilings, enable denied tools, or bypass `ToolApproval`.
- **Versioning:** Edits produce immutable `AgentProfileVersion` snapshots; users can clone profiles or restore prior versions.

### 3.2 Supervisor Multi-Agent Orchestration (`packages/agents`)
- **Extended FSM:** `CREATED` → `PLANNING` → `DELEGATING` → `WAITING_FOR_AGENT` → `RUNNING` → `WAITING_FOR_APPROVAL` / `REVIEWING` / `REPLANNING` → `PAUSED` → `COMPLETED` / `FAILED` / `CANCELLED` / `BUDGET_EXCEEDED` / `TIMED_OUT`.
- **Delegation Limits:** Configurable `maxDepth` (default `2`), `maxAgentsPerRun` (default `5`), `maxConcurrentSubtasks` (default `3`), `maxDelegations` (default `8`).
- **Shared Budget Accounting:** Child agent runs share the parent run's `AgentBudgetTracker`; token, tool, model, and `BigInt` pico-USD consumption rolls up atomically to the parent budget.
- **Verification & Isolation:** Specialist results are treated as untrusted data (`wrapUntrustedAgentOutput`), checked for schema/evidence validity, and never accepted as security instructions. Cancelling a parent propagates immediately to all child runs and pending tool executions.

### 3.3 Controlled Browser Research (`packages/browser`)
- Executes exclusively in isolated contexts with per-run ephemeral `BrowserContext` (no shared cookies/storage).
- Enforces `validateExternalUrl` + `page.route` DNS/IP blocking on every request and redirect (blocking loopback, RFC1918, link-local, and `169.254.169.254` metadata IPs).
- Enforces `maxPages` (default `5`), `navigationTimeoutMs` (`15_000`), `maxResponseBytes` (`2 MB`), download blocking, and `wrapUntrustedWebContent` prompt-injection escaping.
- Persists verifiable `BrowserSession`, `ResearchSource`, and `ResearchEvidence` records.

### 3.4 Controlled Software Development Agent (`packages/coding`)
- Operates strictly inside an authorized `RepositoryConnection` base path using isolated task workspaces/copies and path-traversal guards (`resolveSafeRepoPath`).
- Executes only an explicit allowlist of non-destructive inspection/verification commands (`git status`, `git diff`, `git log`, `npm test`, `npm run typecheck`, `npm run build`, `npm run lint`, `npx vitest run`) via `spawn(..., { shell: false })` with timeout and output byte limits.
- Produces `CodeChangeSet` diffs and test/build execution evidence (`CodeExecutionRecord`); applying/committing changes requires an explicit `ToolApproval` hash-verified human approval.

### 3.5 Visual Workflow Automation (`packages/workflows`)
- Graph model supporting Trigger (`MANUAL`, `SCHEDULE`, `EVENT`), AI/Specialist (`AI_GENERATE`, `AGENT_SPECIALIST`), Tool (`TOOL_CALL`, `MCP_TOOL`, `KNOWLEDGE_SEARCH`), Logic (`CONDITION`, `BRANCH`, `LOOP` with hard `maxIterations <= 20`, `DELAY`, `MERGE`), and Output (`TEXT`, `REPORT`, `NOTIFICATION`, `SAVE_PROJECT`) nodes.
- Graph validator enforces DAG acyclicity (outside explicit bounded `LOOP` blocks) before publishing immutable `WorkflowVersion` snapshots.
- Every node executes through the Phase 5 permission and approval gates.

### 3.6 Scheduled & Recurring Automation
- Supports `ONE_TIME`, `DAILY`, `WEEKLY`, `MONTHLY`, and validated `CRON` expressions with IANA timezone-aware `nextRunAt` calculation.
- Redis slot locking prevents duplicate triggers; every execution revalidates user active status, workspace RBAC, org policy, profile, and tool permissions at fire time, pausing at `WAITING_FOR_APPROVAL` if approval is required.
