import { appError } from "@nexvision/shared";
import { assertValidMinorUnits, computeBasisPointsAmount, multiplyMinorUnits } from "./money.js";
import type { TaxConfig } from "./types.js";

export interface DraftInvoiceLine {
  readonly description: string;
  readonly quantity: number;
  readonly unitAmountMinor: bigint;
  readonly lineType: "CHARGE" | "DISCOUNT" | "ADJUSTMENT";
}

export interface CalculatedInvoiceTotals {
  readonly subtotalMinor: bigint;
  readonly discountMinor: bigint;
  readonly taxMinor: bigint;
  readonly totalMinor: bigint;
}

export const calculateInvoiceTotals = (
  lines: readonly DraftInvoiceLine[],
  taxConfig?: TaxConfig,
): CalculatedInvoiceTotals => {
  let subtotalMinor = 0n;
  let discountMinor = 0n;

  for (const line of lines) {
    const lineAmount = multiplyMinorUnits(line.unitAmountMinor, line.quantity);
    if (line.lineType === "DISCOUNT") {
      discountMinor += lineAmount;
    } else if (line.lineType === "ADJUSTMENT") {
      subtotalMinor += lineAmount;
    } else {
      subtotalMinor += lineAmount;
    }
  }

  const discountedBase = subtotalMinor > discountMinor ? subtotalMinor - discountMinor : 0n;
  const taxMinor = taxConfig
    ? computeBasisPointsAmount(discountedBase, taxConfig.rateBasisPoints)
    : 0n;
  const totalMinor = discountedBase + taxMinor;

  return { subtotalMinor, discountMinor, taxMinor, totalMinor };
};

export const assertRefundWithinBalance = (params: {
  readonly paymentAmountMinor: bigint;
  readonly alreadyRefundedMinor: bigint;
  readonly requestedRefundMinor: bigint;
}): bigint => {
  assertValidMinorUnits(params.paymentAmountMinor, "paymentAmountMinor");
  assertValidMinorUnits(params.alreadyRefundedMinor, "alreadyRefundedMinor");
  assertValidMinorUnits(params.requestedRefundMinor, "requestedRefundMinor");
  if (params.requestedRefundMinor === 0n) {
    throw appError("VALIDATION_ERROR", "Refund amount must be greater than zero.", 400);
  }
  const remaining = params.paymentAmountMinor - params.alreadyRefundedMinor;
  if (params.requestedRefundMinor > remaining) {
    throw appError(
      "CONFLICT",
      `Requested refund (${params.requestedRefundMinor}) exceeds refundable balance (${remaining}).`,
      409,
    );
  }
  return params.alreadyRefundedMinor + params.requestedRefundMinor;
};

export const formatInvoiceNumber = (yearUtc: number, sequenceNumber: number): string =>
  `NV-${yearUtc}-${String(sequenceNumber).padStart(6, "0")}`;
