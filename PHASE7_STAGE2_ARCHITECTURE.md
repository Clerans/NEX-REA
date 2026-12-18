# PHASE 7 — STAGE 2 ARCHITECTURE: `@nexvision/billing` & API INTEGRATION

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-19  

---

## 1. Package Layout (`packages/billing`)

```text
packages/billing/src/
├── types.ts                  # Canonical Plan, Subscription, Entitlement, Invoice, Payment, Webhook types
├── money.ts                  # BigInt minor-unit arithmetic, configurable tax/discount math (zero floats)
├── plans.ts                  # 6 configurable plan tiers (FREE, STARTER, PRO, TEAM, BUSINESS, ENTERPRISE)
├── subscriptionFsm.ts        # Explicit subscription state machine & transition validator
├── entitlements.ts           # Server-side entitlement & quota/feature resolution (grace & override aware)
├── invoices.ts               # Invoice line aggregation, tax/discount calculation, refund balance checks
├── reconciliation.ts         # Internal vs provider status reconciliation discrepancy detector
├── providerAdapter.ts        # PaymentGatewayAdapter contract + HMAC webhook verification + test-only adapter
├── billing.test.ts           # Comprehensive unit tests
└── index.ts                  # Public exports
```

---

## 2. Subscription Lifecycle State Machine

| From State | Valid Transitions |
|---|---|
| `INCOMPLETE` | `TRIALING`, `ACTIVE`, `CANCELED`, `EXPIRED` |
| `TRIALING` | `ACTIVE`, `PAST_DUE`, `CANCEL_AT_PERIOD_END`, `CANCELED`, `EXPIRED` |
| `ACTIVE` | `ACTIVE` (plan change/renewal), `PAST_DUE`, `PAUSED`, `CANCEL_AT_PERIOD_END`, `CANCELED` |
| `PAST_DUE` | `ACTIVE` (payment recovered), `CANCELED`, `EXPIRED`, `PAUSED` |
| `PAUSED` | `ACTIVE`, `CANCELED`, `EXPIRED` |
| `CANCEL_AT_PERIOD_END` | `ACTIVE` (reactivate), `CANCELED`, `EXPIRED` |
| `CANCELED` | `ACTIVE` (explicit resubscribe), `EXPIRED` |
| `EXPIRED` | Terminal (requires new subscription checkout) |

- **Entitlement Grace Policy:** `ACTIVE` and `TRIALING` receive plan entitlements. `CANCEL_AT_PERIOD_END` retains entitlements until `currentPeriodEnd`. `PAST_DUE` retains entitlements only while `now <= gracePeriodEndsAt`. `INCOMPLETE`, `PAUSED`, `CANCELED`, and `EXPIRED` fall back strictly to `FREE`/revoked paid entitlements.

---

## 3. Configurable Six-Plan Catalogue

Seeded via idempotent `ensureBaselineSeedData(prisma)` using configurable placeholder minor units (`0` for `FREE`, `null`/negotiated for `ENTERPRISE`, and clearly marked placeholder minor units for `STARTER`, `PRO`, `TEAM`, `BUSINESS`—never hardcoded as final commercial pricing). Every `SubscriptionItem` snapshots `unitAmountMinor` and `currency` so later plan price updates never mutate existing subscriptions or historical invoices.

---

## 4. Webhook Ingestion & Security Architecture

1. Express raw-body capture on `/api/v1/billing/webhooks/:provider` (mounted before/alongside JSON parsing) verifies HMAC-SHA256 signatures using `crypto.timingSafeEqual` and validates timestamp skew (`<= 300s`).
2. Creates a `BillingWebhookEvent` row (`status: RECEIVED`) guarded by `@@unique([provider, externalEventId])`; duplicate deliveries short-circuit idempotently with `200 { deduplicated: true }`.
3. Transactional processor claims `RECEIVED` -> `PROCESSING` -> updates subscription/invoice/payment/refund -> `PROCESSED` (or `FAILED` with error message without secrets).
4. Background worker (`worker.ts`) periodically expires elapsed trials, enforces grace-period expirations (`PAST_DUE` -> `EXPIRED`), processes `CANCEL_AT_PERIOD_END` transitions at `currentPeriodEnd`, and retries `FAILED` webhook events with bounded backoff.

---

## 5. Authorization Boundaries

- `GET /api/v1/billing/plans` & `/plans/:planId`: authenticated workspace/org users.
- `GET /api/v1/organizations/:organizationId/billing/*`: requires `billing:read` (`OWNER`, `ADMIN` if granted—currently `OWNER` + `BILLING_ADMIN`). Wait: check `SYSTEM_ROLE_PERMISSIONS.ADMIN` vs Stage 2K (`ADMIN`: only billing capabilities explicitly granted; `OWNER` & `BILLING_ADMIN` have `billing:read` & `billing:manage`).
- `POST /api/v1/organizations/:organizationId/billing/{checkout,change-plan,cancel,reactivate,refund}`: requires `billing:manage` and `Organization.status === "ACTIVE"` (or reactivation allowed per policy; suspended orgs cannot checkout new paid plans).
- Frontend-supplied prices, currency, or paid statuses are ignored; the backend resolves prices exclusively from `PlanPrice` records.
