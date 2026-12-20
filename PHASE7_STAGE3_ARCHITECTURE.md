# PHASE 7 — STAGE 3 ARCHITECTURE: `@nexvision/usage` & QUOTA ENGINE

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-20  

---

## 1. Package Layout (`packages/usage`)

```text
packages/usage/src/
├── types.ts          # Canonical UsageEvent, ResourceType, Unit, ActorType, QuotaCategory, Reservation types
├── pricing.ts        # Versioned ModelPricingRegistry (BigInt pico-USD & minor-unit cents, unknown-cost safe)
├── attribution.ts    # Parent/child execution hierarchy & non-double-counting rules
├── quotaPolicy.ts    # Hard/soft/warning quota evaluation & billing period resolution
├── reconciliation.ts # Event-ledger vs aggregate reconciliation & rebuild helpers
├── usage.test.ts     # Comprehensive Stage 3 unit tests
└── index.ts          # Public exports
```

---

## 2. Parent / Child Agent Attribution Rules (Zero Double-Counting)

```text
Root AgentRun (rootExecutionId = R1, parentExecutionId = null)
  ├── Leaf AI Model Call (idempotencyKey = "agent:step:<stepId>", billable = true, rootExecutionId = R1)
  ├── Child AgentRun (id = C1, rootExecutionId = R1, parentExecutionId = R1)
  │     ├── Leaf Browser Research (idempotencyKey = "research:session:<S1>", billable = true, rootExecutionId = R1, parentExecutionId = C1)
  │     └── Leaf Tool Execution (idempotencyKey = "tool:exec:<T1>", billable = true, rootExecutionId = R1, parentExecutionId = C1)
  └── Root Summary Event (optional non-billable summary: isBillable = false)
```

- **Rule 1:** Actual resource consumption (`AI_TOKENS`, `TOOL_EXECUTION`, `BROWSER_RESEARCH`, etc.) is recorded **once** at the leaf execution with `isBillable: true`, `rootExecutionId`, and `parentExecutionId`.
- **Rule 2:** Parent aggregation queries sum `where: { rootExecutionId, isBillable: true }` — never emitting a second billable `UsageEvent` for the parent's summary of its children.

---

## 3. Atomic Quota Reservation Protocol

1. **Resolve Limits & Period:** Query Stage 2 `Subscription` (`currentPeriodStart`, `currentPeriodEnd`; fallback to UTC month `[1st 00:00Z, next 1st 00:00Z)` for Free/unsubscribed orgs) and `BillingService.resolveOrganizationEntitlements(orgId)` + `Organization.status` + `Workspace.status`.
2. **PostgreSQL Row-Level Lock (`$transaction`):**
   - Lock organization quota scope (`SELECT id FROM organizations WHERE id = $1 FOR UPDATE`).
   - Sum committed billable usage in the active period (`UsageEvent` where `isBillable = true`, `occurredAt >= periodStart`, `occurredAt < periodEnd`) **plus** active unexpired `UsageReservation` rows (`status = 'RESERVED' AND expiresAt > now`).
   - If `committed + reserved + requested > hardLimit`: reject immediately with `429` / `403` (`QUOTA_EXCEEDED` / `RATE_LIMITED`) and record a non-billable `quota.rejected` audit/metric event without consuming quota.
   - Otherwise, atomically insert `UsageReservation` (`status = 'RESERVED'`, `expiresAt = now + ttlMs`).
3. **Commit / Release:**
   - `commitQuota(reservationId, actualQuantity, usageEventInput)`: inside `$transaction`, conditionally claims `status = 'RESERVED'` -> `'COMMITTED'`, inserts the idempotent `UsageEvent` (`actualQuantity`), and updates `UsageAggregateDaily` + `UsageAggregateMonthly`.
   - `releaseQuota(reservationId)`: conditionally marks `status = 'RESERVED'` -> `'RELEASED'` on failure/cancellation before consumption.
   - Background worker (`worker.ts`) sweeps `RESERVED` rows with `expiresAt < now` -> `'EXPIRED'` every 30s so crashed processes never leak quota.
