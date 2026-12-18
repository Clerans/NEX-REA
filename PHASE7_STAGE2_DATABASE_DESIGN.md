# PHASE 7 — STAGE 2 DATABASE DESIGN

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Target Migration:** `add_phase7_stage2_subscription_billing`  

---

## 1. Enums Added
- `PlanTier`: `FREE | STARTER | PRO | TEAM | BUSINESS | ENTERPRISE`
- `PlanStatus`: `ACTIVE | ARCHIVED | DRAFT`
- `BillingInterval`: `MONTHLY | ANNUAL | CUSTOM`
- `SubscriptionStatus`: `INCOMPLETE | TRIALING | ACTIVE | PAST_DUE | PAUSED | CANCEL_AT_PERIOD_END | CANCELED | EXPIRED`
- `InvoiceStatus`: `DRAFT | OPEN | PAID | PAST_DUE | VOID | UNCOLLECTIBLE`
- `PaymentStatus`: `PENDING | SUCCEEDED | FAILED | CANCELED | REFUNDED | PARTIALLY_REFUNDED`
- `RefundStatus`: `PENDING | SUCCEEDED | FAILED`
- `WebhookProcessingStatus`: `RECEIVED | PROCESSING | PROCESSED | FAILED | IGNORED`

## 2. Models & Financial Integrity Constraints

1. **`Plan` (`plans`)**: `id`, `slug` (`@unique`), `tier` (`PlanTier` `@unique`), `name`, `description`, `status`, `trialDays`, `isCustomEnterprise`, `effectiveFrom`, timestamps.
2. **`PlanPrice` (`plan_prices`)**: `id`, `planId`, `interval`, `currency` (3-letter ISO), `unitAmountMinor` (`BigInt?` — nullable for custom Enterprise), `version`, `isActive`, `externalPriceId?`, unique `(planId, interval, currency, version)`.
3. **`PlanFeature` (`plan_features`)**: `id`, `planId`, `featureKey`, `valueType` (`BOOLEAN | LIMIT | ENUM | JSON`), `limitValue` (`BigInt?`), `boolValue` (`Boolean?`), `textValue?`, `version`, unique `(planId, featureKey, version)`.
4. **`BillingCustomer` (`billing_customers`)**: `id`, `organizationId` (`@unique`), `provider`, `externalCustomerId`, `billingEmail`, `taxId?`, unique `(provider, externalCustomerId)`.
5. **`Subscription` (`subscriptions`)**: `id`, `organizationId`, `planId`, `planPriceId`, `status` (`SubscriptionStatus`), `interval`, `currency`, `currentPeriodStart`, `currentPeriodEnd`, `trialEndsAt?`, `gracePeriodEndsAt?`, `cancelAtPeriodEnd`, `canceledAt?`, `externalSubscriptionId?` (`@unique`), `version` (optimistic concurrency lock). Index `(organizationId, status)`, `(currentPeriodEnd)`.
6. **`SubscriptionItem` (`subscription_items`)**: `id`, `subscriptionId`, `planId`, `planPriceId`, `quantity`, `unitAmountMinor` (`BigInt`), `currency` (preserves historical price snapshot).
7. **`SubscriptionEvent` (`subscription_events`)**: `id`, `subscriptionId`, `organizationId`, `eventType`, `fromStatus?`, `toStatus`, `actorUserId?`, `metadataJson?`, `createdAt`.
8. **`Entitlement` (`entitlements`)**: `id`, `organizationId`, `subscriptionId?`, `featureKey`, `boolValue?`, `limitValue` (`BigInt?`), `textValue?`, `isOverride`, `expiresAt?`, unique `(organizationId, featureKey)`.
9. **`Invoice` (`invoices`)**: `id`, `invoiceNumber` (`@unique`), `organizationId`, `subscriptionId?`, `billingCustomerId?`, `status`, `currency`, `subtotalMinor` (`BigInt`), `taxMinor` (`BigInt`), `discountMinor` (`BigInt`), `totalMinor` (`BigInt`), `amountPaidMinor` (`BigInt`), `amountDueMinor` (`BigInt`), `periodStart`, `periodEnd`, `issuedAt`, `dueAt?`, `paidAt?`. Sequence counter via `InvoiceSequence` or atomic serial allocation. Delete restricted (`onDelete: Restrict` on `Organization`? Note: `Organization` retains `onDelete: Cascade` only where Stage 1 tests delete test orgs, while application endpoints never physically delete invoices).
10. **`InvoiceLine` (`invoice_lines`)**: `id`, `invoiceId`, `description`, `quantity`, `unitAmountMinor` (`BigInt`), `amountMinor` (`BigInt`), `lineType` (`CHARGE | TAX | DISCOUNT | ADJUSTMENT`).
11. **`Payment` (`payments`)**: `id`, `organizationId`, `invoiceId`, `provider`, `externalPaymentId` (`@unique` nullable scoped via `(provider, externalPaymentId)`), `status`, `currency`, `amountMinor` (`BigInt`), `refundedMinor` (`BigInt` default 0), `paidAt?`, `failureCode?`, `failureMessage?`.
12. **`PaymentAttempt` (`payment_attempts`)**: `id`, `paymentId`, `attemptNumber`, `status`, `externalAttemptId?`, `errorCode?`, `errorMessage?`, `createdAt`.
13. **`Refund` (`refunds`)**: `id`, `organizationId`, `paymentId`, `invoiceId`, `provider`, `externalRefundId?`, `amountMinor` (`BigInt`), `currency`, `status`, `reason`, `createdById?`, `createdAt`, unique `(provider, externalRefundId)`.
14. **`BillingWebhookEvent` (`billing_webhook_events`)**: `id`, `provider`, `externalEventId`, `eventType`, `signatureVerified`, `status`, `payloadJson`, `errorMessage?`, `attempts`, `receivedAt`, `processedAt?`, unique `(provider, externalEventId)`.
15. **`BillingLedgerEntry` (`billing_ledger_entries`)**: `id`, `organizationId`, `invoiceId?`, `paymentId?`, `refundId?`, `entryType` (`CHARGE | PAYMENT | REFUND | ADJUSTMENT`), `amountMinor` (`BigInt`), `currency`, `idempotencyKey` (`@unique`), `description`, `createdAt`.
16. **`SubscriptionUsage` (`subscription_usages`)**: `id`, `organizationId`, `subscriptionId`, `periodStart`, `periodEnd`, `totalCostPicoUsd` (`BigInt`), `totalRequests` (`BigInt`), `snapshotAt`, unique `(subscriptionId, periodStart, periodEnd)`.
17. **`BillingAdjustment` (`billing_adjustments`)**: `id`, `organizationId`, `invoiceId?`, `amountMinor` (`BigInt`), `currency`, `reason`, `createdById`, `createdAt`.
