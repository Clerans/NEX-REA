import { appError } from "@nexvision/shared";

/** Validates that a monetary amount in integer minor units is safe and finite. */
export const assertValidMinorUnits = (amount: bigint, label = "amount"): void => {
  if (amount < 0n) {
    throw appError("VALIDATION_ERROR", `${label} cannot be negative.`, 400);
  }
};

/** Multiplies unit minor price by positive integer quantity using exact BigInt arithmetic. */
export const multiplyMinorUnits = (unitMinor: bigint, quantity: number): bigint => {
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw appError("VALIDATION_ERROR", "Quantity must be a non-negative integer.", 400);
  }
  assertValidMinorUnits(unitMinor, "unitMinor");
  return unitMinor * BigInt(quantity);
};

/**
 * Computes exact integer percentage/basis-points fee or tax using half-up rounding.
 * 10000 basis points = 100.00%.
 */
export const computeBasisPointsAmount = (baseMinor: bigint, basisPoints: number): bigint => {
  assertValidMinorUnits(baseMinor, "baseMinor");
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) {
    throw appError("VALIDATION_ERROR", "basisPoints must be an integer between 0 and 10000.", 400);
  }
  if (basisPoints === 0 || baseMinor === 0n) return 0n;
  return (baseMinor * BigInt(basisPoints) + 5000n) / 10_000n;
};

/** Formats integer minor units (e.g., 2500 USD cents -> "25.00") strictly via BigInt string ops. */
export const formatMinorUnits = (amountMinor: bigint, decimalDigits = 2): string => {
  const neg = amountMinor < 0n;
  const abs = neg ? -amountMinor : amountMinor;
  const divisor = 10n ** BigInt(decimalDigits);
  const whole = abs / divisor;
  const frac = (abs % divisor).toString().padStart(decimalDigits, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
};
