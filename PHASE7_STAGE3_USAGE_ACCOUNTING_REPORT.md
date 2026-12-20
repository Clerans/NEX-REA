# NEXVISION AI — Phase 7 / Stage 3: Usage Accounting Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `edebdd4`  
**Migration:** `20261220080441_add_phase7_stage3_usage_metering_quotas`  

## 1. Canonical Immutable Usage Ledger
All resource consumption flows into `usage_events` (`UsageEvent`), an append-only ledger scoped by `organizationId`, optional `workspaceId`, and optional `userId`.

- **Explicit Enumerated Types:**
  - `UsageResourceType`: `AI_TOKENS`, `AI_REQUEST`, `TOOL_EXECUTION`, `AGENT_EXECUTION`, `BROWSER_RESEARCH`, `WORKFLOW_EXECUTION`, `DOCUMENT_STORAGE`, `FILE_UPLOAD`, `DOCUMENT_PROCESSING`, `OTHER`
  - `UsageUnit`: `TOKEN`, `REQUEST`, `EXECUTION`, `BYTE`, `SECOND`, `JOB`, `UNIT`
  - `UsageActorType`: `USER`, `AGENT`, `WORKFLOW`, `SCHEDULE`, `SYSTEM`
- **Database Idempotency:** Every event carries a unique `idempotencyKey`. `UsageQuotaService.recordUsageEvent` guards both via an inner transaction `findUnique` and a `P2002` unique-constraint race fallback so concurrent duplicate replays never create duplicate charges.
- **No Historical Mutation:** Corrections (such as document deletion storage reclamation `doc:delete:<docId>`) are recorded as `UsageAdjustment` rows referencing `organizationId` and optional `referenceEventId`, leaving historical `UsageEvent` records immutable.

## 2. Exact Monetary Precision (`BigInt`)
- Implemented in `packages/usage/src/pricing.ts` (`computeTokenCostBigInt`, `resolvePricingRecord`, `DEFAULT_USAGE_PRICING_VERSION = "2026-12-v1"`).
- Token rates are stored in micro-USD per 1M tokens (`BigInt`), which equals pico-USD per token (`10^-12` USD).
- `estimatedCostPicoUsd` and `estimatedCostMinor` (integer USD cents, rounded up when non-zero via `(pico + 10_000_000_000n - 1n) / 10_000_000_000n`) are computed strictly with `BigInt` arithmetic—zero JavaScript `number` floats are used in financial totals.
- Provider-reported costs (`actualCostPicoUsd`, `actualCostMinor`) are stored separately from estimated costs (`estimatedCostPicoUsd`, `estimatedCostMinor`). Unknown models return `costKnown: false` with `0n` rather than fabricating a rate.
- `UsagePricingVersion` rows are seeded idempotently in `apps/api/src/db/seed.ts` without altering prior historical events.

## 3. Instrumented Execution Paths
1. **AI Conversations (`PrismaMeteringRepository.recordBillingUsageAndRollup`):** Emits `AI_TOKENS` (`idempotencyKey: ai:gen:<generationId>`) whenever `organizationId` is present; streaming reconnects or duplicate metering calls deduplicate cleanly.
2. **Documents (`apps/api/src/routes/documents.ts`):** Reserves `DOCUMENT_STORAGE` bytes before object storage write; commits on DB+queue success; releases on error; emits negative `UsageAdjustment` on `DELETE /documents/:id`.
3. **Browser Research (`apps/api/src/routes/research.ts`):** Reserves `BROWSER_RESEARCH` execution before `BrowserResearchRunner`; commits on completion; releases on failure.
4. **Coding Tasks (`apps/api/src/routes/coding.ts`):** Reserves `TOOL_EXECUTION` before workspace analysis/command execution and commits on creation.
5. **Workflows (`apps/api/src/routes/workflows.ts`):** Reserves `WORKFLOW_EXECUTION` before DAG execution and commits upon completion/pause.
6. **Multi-Agent Runs (`apps/api/src/routes/agentRuns.ts`):** Reserves `AGENT_EXECUTION` before dispatch, records leaf subtask events with `isBillable: true`, and records parent supervisor summaries with `isBillable: false`.

## 4. Ledger vs. Aggregate Reconciliation
- `UsageAggregateDaily` and `UsageAggregateMonthly` are updated atomically inside the same Prisma transaction as `UsageEvent` insertion (only when `isBillable = true`).
- `POST /api/v1/organizations/:orgId/usage/reconcile` executes `reconcileUsageAggregates` (`packages/usage/src/reconciliation.ts`), comparing grouped `UsageEvent` sums against `UsageAggregateMonthly` and persisting an immutable `UsageReconciliationRun` (`MATCHED` or `DISCREPANCY_FOUND`).
