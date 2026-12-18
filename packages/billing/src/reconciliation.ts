import type { PaymentStatus } from "./types.js";

export interface InternalPaymentSnapshot {
  readonly paymentId: string;
  readonly externalPaymentId: string | null;
  readonly status: PaymentStatus;
  readonly amountMinor: bigint;
  readonly currency: string;
}

export interface ProviderPaymentSnapshot {
  readonly externalPaymentId: string;
  readonly status: PaymentStatus;
  readonly amountMinor: bigint;
  readonly currency: string;
}

export interface ReconciliationDiscrepancy {
  readonly paymentId: string;
  readonly externalPaymentId: string | null;
  readonly kind: "MISSING_IN_PROVIDER" | "STATUS_MISMATCH" | "AMOUNT_MISMATCH" | "CURRENCY_MISMATCH";
  readonly internalValue: string;
  readonly providerValue: string;
}

/**
 * Compares internal persisted payments against provider-reported statuses without auto-mutating ledger rows.
 * Discrepancies are surfaced cleanly for operator/financial review.
 */
export const reconcilePayments = (
  internal: readonly InternalPaymentSnapshot[],
  provider: readonly ProviderPaymentSnapshot[],
): {
  readonly checkedCount: number;
  readonly matchedCount: number;
  readonly discrepancies: readonly ReconciliationDiscrepancy[];
} => {
  const byExternal = new Map(provider.map((p) => [p.externalPaymentId, p]));
  const discrepancies: ReconciliationDiscrepancy[] = [];
  let matchedCount = 0;

  for (const row of internal) {
    if (!row.externalPaymentId) {
      discrepancies.push({
        paymentId: row.paymentId,
        externalPaymentId: null,
        kind: "MISSING_IN_PROVIDER",
        internalValue: row.status,
        providerValue: "NONE",
      });
      continue;
    }

    const remote = byExternal.get(row.externalPaymentId);
    if (!remote) {
      discrepancies.push({
        paymentId: row.paymentId,
        externalPaymentId: row.externalPaymentId,
        kind: "MISSING_IN_PROVIDER",
        internalValue: row.status,
        providerValue: "NOT_FOUND",
      });
      continue;
    }

    let hasIssue = false;
    if (remote.status !== row.status) {
      hasIssue = true;
      discrepancies.push({
        paymentId: row.paymentId,
        externalPaymentId: row.externalPaymentId,
        kind: "STATUS_MISMATCH",
        internalValue: row.status,
        providerValue: remote.status,
      });
    }
    if (remote.amountMinor !== row.amountMinor) {
      hasIssue = true;
      discrepancies.push({
        paymentId: row.paymentId,
        externalPaymentId: row.externalPaymentId,
        kind: "AMOUNT_MISMATCH",
        internalValue: row.amountMinor.toString(),
        providerValue: remote.amountMinor.toString(),
      });
    }
    if (remote.currency.toUpperCase() !== row.currency.toUpperCase()) {
      hasIssue = true;
      discrepancies.push({
        paymentId: row.paymentId,
        externalPaymentId: row.externalPaymentId,
        kind: "CURRENCY_MISMATCH",
        internalValue: row.currency,
        providerValue: remote.currency,
      });
    }

    if (!hasIssue) matchedCount += 1;
  }

  return {
    checkedCount: internal.length,
    matchedCount,
    discrepancies,
  };
};
