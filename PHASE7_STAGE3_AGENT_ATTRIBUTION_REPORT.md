# NEXVISION AI — Phase 7 / Stage 3: Agent Attribution Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Module:** `packages/usage/src/attribution.ts` & `apps/api/src/routes/agentRuns.ts`  

## 1. Execution Hierarchy & Attribution Model
Every multi-step or delegated execution records:
- `rootExecutionId`: Identifier of the root workflow, agent run, or browser research session.
- `parentExecutionId`: Identifier of the immediate parent execution (`null` for root runs).
- `actorType` / `actorId`: Distinguishes `USER`, `AGENT`, `WORKFLOW`, `SCHEDULE`, and `SYSTEM`.

## 2. Double-Counting Prevention Rule
When a supervisor `AgentRun` delegates subtasks to specialist child runs (`delegateToProfiles`):
1. Each **child run** emits a billable leaf `UsageEvent` (`isBillable: true`, `quantity: 1n`, `estimatedCostPicoUsd: 1_000_000n`, `rootExecutionId: parentRun.id`, `parentExecutionId: parentRun.id`).
2. The **parent supervisor run** commits its reservation with a coordinator summary event marked `isBillable: false` and `quantity: 0n` (`operation: "agent.supervisor_summary"`, `estimatedCostPicoUsd: 0n`).
3. `UsageQuotaService.insertUsageEventInTx` increments `UsageAggregateDaily` and `UsageAggregateMonthly` **only** when `isBillable === true`, and `checkQuota` / `reconcileOrganizationUsage` filter exclusively on `isBillable: true`.

When a single-agent run executes without delegation (`subtasks.length === 0`), the root run itself is the leaf execution (`isBillable: true`, `quantity: 1n`).

## 3. Verification Evidence
Verified against PostgreSQL 16 in `apps/api/src/integration/phase7-stage3-usage.integration.test.ts`:
- A delegated run with 2 specialist profiles (`research`, `documentation`) produces 3 `UsageEvent` rows linked by `rootExecutionId`:
  - 2 billable child events (`isBillable: true`, `quantity: 1n` each)
  - 1 non-billable parent summary (`isBillable: false`, `quantity: 0n`)
- Organization aggregates and reconciliation totals count `2n` executions rather than `3n`.
