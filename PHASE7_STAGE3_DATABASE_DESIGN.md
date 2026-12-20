# PHASE 7 — STAGE 3 DATABASE DESIGN

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Target Migration:** `add_phase7_stage3_usage_metering_quotas`  

---

## 1. Enums Added
- `UsageResourceType`: `AI_TOKENS | AI_REQUEST | TOOL_EXECUTION | AGENT_EXECUTION | BROWSER_RESEARCH | WORKFLOW_EXECUTION | DOCUMENT_STORAGE | FILE_UPLOAD | DOCUMENT_PROCESSING | OTHER`
- `UsageUnit`: `TOKEN | REQUEST | EXECUTION | BYTE | SECOND | JOB | UNIT`
- `UsageActorType`: `USER | AGENT | WORKFLOW | SCHEDULE | SYSTEM`
- `UsageReservationStatus`: `RESERVED | COMMITTED | RELEASED | EXPIRED`

## 2. Models & Constraints
1. **`UsagePricingVersion` (`usage_pricing_versions`)**: `id`, `provider`, `model`, `pricingVersion`, `inputPer1MTokensMicros` (`BigInt`), `outputPer1MTokensMicros` (`BigInt`), `cachedPer1MTokensMicros` (`BigInt`), `currency`, `effectiveFrom`, `sourceRef`, unique `(provider, model, pricingVersion)`.
2. **`UsageEvent` (`usage_events`)**: Immutable canonical ledger. `id`, `organizationId`, `workspaceId?`, `userId?`, `actorType`, `actorId?`, `rootExecutionId?`, `parentExecutionId?`, `operationId`, `idempotencyKey` (`@unique`), `resourceType`, `operation`, `provider?`, `model?`, `pricingVersion?`, `quantity` (`BigInt`), `unit`, `inputTokens` (`Int`), `outputTokens` (`Int`), `cachedTokens` (`Int`), `estimatedCostPicoUsd` (`BigInt`), `actualCostPicoUsd` (`BigInt?`), `estimatedCostMinor` (`BigInt`), `actualCostMinor` (`BigInt?`), `currency`, `isBillable` (`Boolean @default(true)`), `billingPeriodStart`, `billingPeriodEnd`, `metadataJson?`, `occurredAt`, `recordedAt`. Indexed on `(organizationId, resourceType, billingPeriodStart, billingPeriodEnd)`, `(workspaceId, occurredAt)`, `(rootExecutionId)`.
3. **`UsageReservation` (`usage_reservations`)**: `id`, `organizationId`, `workspaceId?`, `userId?`, `resourceType`, `idempotencyKey` (`@unique`), `reservedQuantity` (`BigInt`), `committedQuantity` (`BigInt?`), `unit`, `status` (`UsageReservationStatus`), `billingPeriodStart`, `billingPeriodEnd`, `expiresAt`, `committedAt?`, `releasedAt?`, `createdAt`. Indexed on `(organizationId, resourceType, status, expiresAt)`.
4. **`UsageAdjustment` (`usage_adjustments`)**: `id`, `organizationId`, `referenceEventId?`, `resourceType`, `quantityDelta` (`BigInt`), `costDeltaMinor` (`BigInt`), `currency`, `reason`, `createdById?`, `idempotencyKey` (`@unique`), `createdAt`.
5. **`UsageAggregateDaily` (`usage_aggregate_daily`)** & **`UsageAggregateMonthly` (`usage_aggregate_monthly`)**: Rebuildable rollups keyed by `(organizationId, workspaceId, day/monthStart, resourceType, provider, model)`.
6. **`UsageReconciliationRun` (`usage_reconciliation_runs`)**: `id`, `organizationId`, `periodStart`, `periodEnd`, `eventTotalQuantity` (`BigInt`), `aggregateTotalQuantity` (`BigInt`), `discrepancyCount` (`Int`), `status`, `reportJson`, `createdAt`.
