# PHASE 7 — STAGE 2 INITIAL AUDIT: SUBSCRIPTION & BILLING ARCHITECTURE

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `3f2a244`  
**Scope:** Stage 2A Billing Architecture Audit  

---

## 1. Existing Billing-Related Functionality & Data Structures

1. **Usage Ledger (`BillingUsageRecord`, `UsageAnalyticsDaily`):**
   - `apps/api/src/conversations/prismaMeteringRepository.ts` records AI conversation token usage (`inputTokens`, `outputTokens`, `cachedTokens`, `reasoningTokens`, `estimatedCostPicoUsd`, `providerCostPicoUsd`) using `BigInt` fixed precision and an idempotent guard on `generationId`.
   - `BillingUsageRecord` is read-only/immutable via PostgreSQL trigger (`billing_usage_records_immutable_update_trg`), scoped to workspaces/organizations.
   - However, it tracks **AI inference metering only**—not SaaS subscriptions, plans, entitlements, invoices, payments, refunds, or webhooks.
2. **Organization & Workspace Tenancy (`Organization`, `OrganizationMembership`, `Workspace`):**
   - Stage 1 (`3f2a244`) implemented `OrganizationStatus` (`ACTIVE` | `SUSPENDED`), `BILLING_ADMIN` system role, and RBAC permissions `billing:read` and `billing:manage` (assigned to `OWNER`, `BILLING_ADMIN`, and personal workspace owners).
3. **Audit Logging (`AuditLog`):**
   - Captures actor, organization, workspace, action, resourceType, resourceId, correlationId, and metadataJson.
4. **Payment Gateways:**
   - **Zero** external payment gateway SDKs (Stripe, PayHere, Paddle, Adyen, etc.) exist in `package.json`, `packages/`, or `apps/api/`.
5. **Workers & Routes:**
   - Express 5 (`/api/v1/*`) composition root in `apps/api/src/app.ts`; BullMQ + Redis 30s background worker tick in `apps/api/src/worker.ts`.

---

## 2. Missing Components

1. Provider-independent `@nexvision/billing` domain package (`plans`, `subscriptions`, `entitlements`, `invoices`, `payments`, `webhooks`, `refunds`, `reconciliation`, `providers`).
2. SaaS Prisma models (`Plan`, `PlanPrice`, `PlanFeature`, `Subscription`, `SubscriptionItem`, `SubscriptionEvent`, `Entitlement`, `BillingCustomer`, `Invoice`, `InvoiceLine`, `Payment`, `PaymentAttempt`, `Refund`, `BillingWebhookEvent`, `BillingLedgerEntry`, `SubscriptionUsage`, `BillingAdjustment`).
3. Payment provider adapter interface + test-only local adapter (gated strictly away from `NODE_ENV === "production"`).
4. Idempotent HMAC-SHA256 webhook verification, replay protection, and out-of-order / BullMQ recoverable ingestion.
5. Integer minor-unit (`BigInt`) invoice/tax/discount/refund/reconciliation services.
6. Frontend Billing, Plan Comparison, Checkout, Invoice, and Payment History UIs.

---

## 3. Billing Domain Boundaries & Payment Strategy

- **`packages/billing` (`@nexvision/billing`)**: Pure TypeScript domain module depending only on `@nexvision/shared` and `zod` (following `AGENTS.md` inward-dependency rules). Owns FSM transitions, minor-unit (`BigInt` cents) money/invoice/tax/refund math, entitlement evaluation, provider-neutral `PaymentGatewayAdapter` port, webhook normalization & HMAC signature verification, and reconciliation logic.
- **`apps/api` Composition Root**: `PrismaBillingService` orchestrates atomic PostgreSQL transactions, invoice sequence numbers, webhook deduplication (`BillingWebhookEvent`), RBAC enforcement (`billing:read` / `billing:manage`), and `AuditLog` entries.
- **Payment Provider Strategy**: Define `PaymentGatewayAdapter` (customers, checkout sessions, payment confirmation, refunds, signature verification). Provide `LocalTestPaymentAdapter` gated behind `NODE_ENV !== "production"` for automated integration/E2E verification; document production gateway plug-in requirements without claiming live card processing.

---

## 4. Subscription Lifecycle, Entitlements & Authorization

- **Subscription FSM States:** `INCOMPLETE` -> `TRIALING` -> `ACTIVE` -> `PAST_DUE` -> `PAUSED` -> `CANCEL_AT_PERIOD_END` -> `CANCELED` -> `EXPIRED`.
- **Entitlements:** Resolved server-side from the organization's active/trialing subscription + grace period overrides (`Entitlement` + `PlanFeature`), separate from `BILLING_ADMIN` RBAC (which manages billing without granting `conversation:write` or `agent:run`).
- **Webhook Security:** Constant-time HMAC-SHA256 signature verification, `<= 300s` timestamp skew replay check, unique `(provider, externalEventId)` database lock, and BullMQ-compatible retry/failure recording.

---

## 5. Migration & Testing Strategy

- Single strictly additive Prisma migration preserving all Phase 1–7 Stage 1 tables/data.
- Comprehensive Vitest unit tests (money arithmetic, state machine, entitlements, refunds, webhooks), real Postgres+Redis integration & security tests (concurrent double-webhooks, forged signatures, replay, frontend price tampering, over-refund blocking, cross-tenant denial), and Playwright UI E2E verification.
