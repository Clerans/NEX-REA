# PHASE 6 SECURITY REPORT — NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-18  
**Scope:** Multi-Agent Orchestration, Specialist Profiles, Browser Research, Coding Agent, Workflows, Schedules, and Agent Memory  

---

## 1. Security Architecture Summary

Phase 6 preserves the core platform rule: **Agents collaborate; the orchestrator coordinates; the policy engine authorizes; the execution engine enforces; humans retain control.**

No AI model, specialist profile, workflow node, or webpage can grant itself permissions, elevate risk ceilings, expand execution budgets, or bypass human approval gates.

## 2. Implemented Controls & Enforcement Boundaries

### 2.1 Specialist Agent Profiles (`@nexvision/agent-profiles`)
- **Permission Intersection (`intersectProfileToolPermission`)**: Effective tool access is strictly the intersection of RBAC permissions, organization rules, workspace rules, user rules, and the specialist profile's `allowedTools` / `riskCeiling`.
- **Budget Ceiling (`intersectProfileBudget`)**: A specialist profile can only narrow (never increase) the workspace/parent budget.
- **Immutability & Versioning**: Profile updates create immutable `AgentProfileVersion` rows; rollback restores historical specs into a new version without mutating audit history.

### 2.2 Multi-Agent Orchestration (`@nexvision/agents`)
- **Bounded Delegation**: `maxDepth` is capped at `<= 3` (`MAX_DEPTH`), `maxConcurrentSubtasks <= 4`, and `maxTotalDelegations <= 10`.
- **Shared Budget Coordinator (`SharedBudgetCoordinator`)**: All child runs and subtasks charge against the parent run's shared `AgentBudget` (`usedSteps`, `usedToolCalls`, `usedModelCalls`, tokens, `usedCostPicoUsd`). Child agents cannot allocate fresh unlimited budgets.
- **Recursive Cancellation**: Cancelling a parent `AgentRun` atomically cancels child `AgentRun`s, `AgentTask`s, and in-flight `ToolExecution`s inside a Prisma transaction.
- **Untrusted Inter-Agent Output (`wrapUntrustedAgentOutput`)**: Specialist outputs are XML/nonce-delimited as untrusted data before supervisor review.

### 2.3 Controlled Browser Research (`@nexvision/browser`)
- **Isolated Contexts**: Every research session launches an ephemeral Playwright `BrowserContext` (`acceptDownloads: false`, zero shared cookies or storage).
- **SSRF & DNS Rebinding Protection**: Every navigation and sub-resource request is intercepted via `page.route` and validated through `@nexvision/shared`'s `validateExternalUrl` (blocking loopback, link-local `169.254.169.254`, private RFC1918/ULA IPv4/IPv6 ranges, and non-HTTP(S) schemes unless `testAllowLocalhost` is explicitly enabled in non-production tests).
- **Prompt Injection Containment (`wrapUntrustedWebContent`)**: Extracted page text is sanitized and wrapped in `<UNTRUSTED_WEB_CONTENT>` boundaries so webpage instructions are never treated as system directives.
- **Environment Gate**: Disabled by default in production (`ENABLE_BROWSER_RESEARCH=false`).

### 2.4 Software Development Agent (`@nexvision/coding`)
- **Path Traversal & Sensitive File Blocking (`resolveSafeRepoPath`)**: Canonicalizes paths with `path.resolve` + `fs.realpathSync`, rejecting `..` escapes, symlinks pointing outside the repository root, `.env*`, `.git/config`, `.git/hooks`, and private key files (`*.pem`, `*.key`, `id_rsa*`).
- **Command Allowlist (`validateAllowedCodingCommand`)**: Executes with `shell: false` (no shell interpolation, pipes, `&&`, `;`, or command substitution) against an explicit allowlist of inspection/test subcommands (`git status`, `git diff`, `git log`, `npm test`, `npm run typecheck|build|lint`, `npx vitest|tsc`, `node -v`).
- **Human Approval Gate for Mutations**: Proposed file edits never write directly to disk; they stage a `CodeChangeSet` + `ToolApproval` bound with SHA-256 `computeApprovalRequestHash` and apply only after `POST /api/v1/coding/tasks/:id/approve-changes` verifies `coding:approve` RBAC + hash integrity.
- **Repository Root Gate**: Disabled by default (`ENABLE_CODING_AGENT=false`) and constrained by `ALLOWED_CODING_REPO_ROOTS`.

### 2.5 Visual Workflows & Schedules (`@nexvision/workflows`)
- **Cycle & Loop Bounds**: `validateWorkflowGraph` runs Kahn's topological sort to reject cyclic graphs; `LOGIC_LOOP` nodes enforce `maxIterations <= 20`.
- **Execution-Time Revalidation**: `WorkflowExecutionEngine` routes tool nodes through `evaluateToolPermission` and pauses in `WAITING_FOR_APPROVAL` for `HIGH`/`CRITICAL` or `ASK`-policy nodes.
- **Schedule Security (`apps/api/src/worker.ts`)**: Scheduled triggers revalidate active workspace membership and `schedule:manage` / `workflow:run` RBAC at execution time, enforce `MAX_SCHEDULES_PER_WORKSPACE`, and deduplicate via unique `(scheduleId, slotKey)` constraints.

## 3. Release Gates & Known Limitations

- **Artifact Sandbox Origin (`VITE_ARTIFACT_SANDBOX_ORIGIN`)**: Production deployments requiring OS-level iframe CPU isolation should configure a dedicated cross-origin domain for artifact previews.
- **Container & Host Isolation for Coding/Browser Workers**: In multi-tenant production, `ENABLE_CODING_AGENT` and `ENABLE_BROWSER_RESEARCH` should run on isolated worker replicas with network egress policies rather than on the API container.
- **Dependency Advisories**: Inherited Prisma CLI/dev-dependency advisories remain tracked in `npm audit` and documented separately from runtime dependencies.
