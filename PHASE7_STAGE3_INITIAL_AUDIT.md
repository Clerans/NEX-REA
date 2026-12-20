# PHASE 7 — STAGE 3 INITIAL AUDIT: USAGE & QUOTA ARCHITECTURE

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `edebdd4`  
**Scope:** Stage 3A Repository & Usage Source Audit  

---

## 1. Existing Usage, Token, Cost & Storage Accounting

1. **AI Conversation Token & Cost Accounting (`packages/conversations/src/metering.ts`, `apps/api/src/conversations/prismaMeteringRepository.ts`):**
   - Uses `BigInt` pico-USD (`1 USD = 10^12 pico-USD`) via `calculateEstimatedCostPicoUsd` and `microsToPicoUsd`.
   - `BillingUsageRecord` enforces immutability via PostgreSQL trigger and deduplicates on `generationId`, rolling up into `UsageAnalyticsDaily`.
   - **Gaps:** Requires `conversationId` + `generationId` FKs; does not meter agent model calls, tool executions, MCP calls, browser research, coding tasks, workflows, or document storage; does not support versioned `UsagePricingVersion` records or canonical `UsageEvent` ledger entries.
2. **Agent & Tool Accounting (`packages/agents`, `apps/api/src/agents/agentPlatformService.ts`, `apps/api/src/routes/agentRuns.ts`):**
   - Tracks `AgentExecutionBudget` (`usedSteps`, `usedToolCalls`, `usedModelCalls`, `usedInputTokens`, `usedOutputTokens`, `usedCostPicoUsd`) per run.
   - **Gaps:** `AgentExecutionBudget` is a run-level guardrail, not a persistent organization-wide `UsageEvent` ledger or monthly/billing-period quota. Multi-agent `agentRuns.ts` creates parent + child tasks; without root/parent execution attribution rules, parent aggregation risks double-counting child consumption.
3. **Browser Research, Coding, Workflows & Schedules (`research.ts`, `coding.ts`, `workflows.ts`, `schedules.ts`):**
   - Persist domain tables (`BrowserSession`, `CodingWorkspace`, `WorkflowExecution`, `ScheduleExecution`), **none** of which emit canonical `UsageEvent` rows or check organization subscription quotas pre-dispatch.
4. **Document Storage & Ingestion (`documents.ts`, `artifacts.ts`, `packages/knowledge`):**
   - `ProjectDocument` stores `byteSize` and `LocalObjectStorage` writes files to disk, while `ArtifactVersion` stores `content`. Neither enforces `storage.max_bytes` quota before upload nor emits `DOCUMENT_STORAGE` / `FILE_UPLOAD` / `DOCUMENT_PROCESSING` usage events.
5. **Subscription Entitlements (`packages/billing`):**
   - Stage 2 provides `PlanFeature` and `resolveOrganizationEntitlements()` (`projects.max`, `storage.max_bytes`, `agents.max_concurrent`, `workflows.max_active`, `team.members.max`, `browser.research`, `coding.workspace`, `workflows.execute`, `mcp.connect`), **but execution entry points do not yet enforce them via atomic quota reservations**.

---

## 2. Source-to-Metering Integration Matrix

| Execution Boundary | Current State | Target ResourceType / Unit | Pre-Execution Quota Gate | Double-Count Prevention |
|---|---|---|---|---|
| Chat / Streaming / Fallback (`conversations.ts`) | `BillingUsageRecord` only | `AI_TOKENS` (`TOKEN`) + `AI_REQUEST` (`REQUEST`) | `ai.chat` + monthly AI request/token quota | Idempotency key `ai:gen:<generationId>` (reconnects don't double-bill) |
| Tools & MCP (`agentPlatformService.ts`) | Run budget only | `TOOL_EXECUTION` (`EXECUTION`) | `tools.execute` / `mcp.connect` + tool quota | Key `tool:exec:<toolExecutionId>` |
| Agent & Multi-Agent (`agents.ts`, `agentRuns.ts`) | Run budget only | `AGENT_EXECUTION` (`EXECUTION`) + child tool/AI events | `agents.execute` + `agents.max_concurrent` | Billable events recorded at leaf execution (`rootExecutionId`, `parentExecutionId`); parent summaries non-billable |
| Browser Research (`research.ts`) | `BrowserSession` only | `BROWSER_RESEARCH` (`EXECUTION` / page units) | `browser.research` + research quota | Key `research:session:<sessionId>` |
| Coding Workspace (`coding.ts`) | `CodingWorkspace` only | `AGENT_EXECUTION` / `TOOL_EXECUTION` | `coding.workspace` | Key `coding:task:<taskId>` |
| Workflows & Schedules (`workflows.ts`, `schedules.ts`) | `WorkflowExecution` only | `WORKFLOW_EXECUTION` (`EXECUTION`) | `workflows.execute` + `workflows.max_active` | Key `workflow:exec:<executionId>` |
| Document Upload & Storage (`documents.ts`) | `ProjectDocument.byteSize` | `DOCUMENT_STORAGE` (`BYTE`), `FILE_UPLOAD` (`BYTE`), `DOCUMENT_PROCESSING` (`JOB`) | `documents.upload` + `storage.max_bytes` atomic reservation | Delta accounting (`+bytes` on upload, `-bytes` reversal on delete); key `doc:storage:<docId>` |

---

## 3. Proposed Unified Architecture

1. **`packages/usage` (`@nexvision/usage`):** Canonical `UsageEvent`, `UsageResourceType`, `UsageUnit`, `UsageActorType`, versioned `ModelPricingVersion` registry (using `BigInt` pico-USD & minor-unit cents), parent/child attribution helpers, quota policy evaluator (hard/soft/warning thresholds), and aggregation/reconciliation helpers.
2. **Database (`prisma/schema.prisma`):** Additive migration adding `UsageEvent` (immutable ledger with unique `idempotencyKey`), `UsageReservation` (atomic PostgreSQL row-locked capacity reservations with expiration & commit/release), `UsageAdjustment` (immutable reversal/credit events), `UsagePricingVersion`, `UsageAggregateDaily`, `UsageAggregateMonthly`, and `UsageReconciliationRun`.
3. **Central `UsageQuotaService` (`apps/api/src/usage/usageQuotaService.ts`):**
   - `reserveQuota` / `commitQuota` / `releaseQuota` using `SELECT ... FOR UPDATE` / serializable atomic PostgreSQL transactions so concurrent requests cannot overspend hard quotas.
   - Integrates with Stage 2 `BillingService.resolveOrganizationEntitlements()` and billing period boundaries (`currentPeriodStart` -> `currentPeriodEnd`, defaulting to UTC calendar month for Free orgs).
4. **API & Frontend:** `/api/v1/organizations/:orgId/usage/{summary,history,breakdown,quotas}`, `/api/v1/workspaces/:workspaceId/usage/summary`, `/api/v1/users/me/usage`, and upgraded `UsagePage.tsx` showing plan limits, remaining quotas, soft warnings, estimated vs provider-reported costs, and provider/model breakdowns.
