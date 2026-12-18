# PHASE 7 — STAGE 2 FINANCIAL INTEGRITY REPORT

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-19  

---

## 1. Arithmetic & Ledger Design
- **Zero Floating-Point Money Math:** All prices, subtotals, discounts, basis-point tax (`computeBasisPointsAmount`), invoices, payments, refunds, and ledger entries operate strictly on `BigInt` integer minor units (`packages/billing/src/money.ts`).
- **Historical Price Snapshots:** `SubscriptionItem` snapshots `unitAmountMinor` and `currency` at subscription/checkout creation so subsequent `PlanPrice` updates never alter active customer obligations or issued invoices.
- **Double-Entry Auditability:** `BillingLedgerEntry` records `CHARGE` (`+totalMinor`), `PAYMENT` (`-amountMinor`), and `REFUND` (`-amountMinor`) keyed by unique `idempotencyKey` (`charge:<invoiceId>`, `payment:<paymentId>`, `refund:<refundId>`).

## 2. Refund, Over-Refund & Reconciliation Controls
- `assertRefundWithinBalance` blocks `0` or over-balance refunds; `processRefund` uses optimistic concurrency (`where: { id, refundedMinor: payment.refundedMinor }`) inside `$transaction` to prevent concurrent double refunds (`409`).
- `reconcilePayments` compares internal payment status, amount, and currency against `PaymentGatewayAdapter.retrievePaymentStatus` and reports discrepancies without silently rewriting ledger history.
