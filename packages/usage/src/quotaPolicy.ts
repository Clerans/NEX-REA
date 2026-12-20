import { appError } from "@nexvision/shared";
import type { QuotaEvaluationResult } from "./types.js";

/** Returns the active monthly UTC billing window containing `now` when no paid subscription period exists. */
export const getUtcMonthPeriod = (now: Date = new Date()): {
  readonly start: Date;
  readonly end: Date;
} => {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return { start, end };
};

/**
 * Evaluates a quota request against hard limits and configurable soft warning threshold (default 80%).
 * `hardLimit === null` represents an unlimited entitlement.
 */
export const evaluateQuotaPolicy = (params: {
  readonly hardLimit: bigint | null;
  readonly used: bigint;
  readonly reserved: bigint;
  readonly requested: bigint;
  readonly softWarningPercent?: number;
}): QuotaEvaluationResult => {
  if (params.requested < 0n || params.used < 0n || params.reserved < 0n) {
    throw appError("VALIDATION_ERROR", "Quota quantities cannot be negative.", 400);
  }

  const softPct = params.softWarningPercent ?? 80;
  if (params.hardLimit === null) {
    return {
      allowed: true,
      hardLimit: null,
      used: params.used,
      reserved: params.reserved,
      requested: params.requested,
      remaining: null,
      utilizationPercent: 0,
      softWarningTriggered: false,
    };
  }

  const projected = params.used + params.reserved + params.requested;
  const remainingBefore =
    params.hardLimit > params.used + params.reserved
      ? params.hardLimit - (params.used + params.reserved)
      : 0n;

  if (projected > params.hardLimit) {
    return {
      allowed: false,
      hardLimit: params.hardLimit,
      used: params.used,
      reserved: params.reserved,
      requested: params.requested,
      remaining: remainingBefore,
      utilizationPercent: 100,
      softWarningTriggered: true,
      reason: `Quota exceeded: requested ${params.requested}, remaining ${remainingBefore} of ${params.hardLimit}.`,
    };
  }

  const util =
    params.hardLimit === 0n
      ? 100
      : Number((projected * 100n) / params.hardLimit);

  return {
    allowed: true,
    hardLimit: params.hardLimit,
    used: params.used,
    reserved: params.reserved,
    requested: params.requested,
    remaining: params.hardLimit - projected,
    utilizationPercent: util,
    softWarningTriggered: util >= softPct,
  };
};
