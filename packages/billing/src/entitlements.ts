import { getDefaultFreePlanFeatures } from "./plans.js";
import type {
  EntitlementKey,
  NormalizedEntitlement,
  PlanFeatureSpec,
  SubscriptionStatus,
} from "./types.js";

export interface EntitlementEvaluationInput {
  readonly subscriptionStatus: SubscriptionStatus | null;
  readonly currentPeriodEnd: Date | null;
  readonly trialEndsAt: Date | null;
  readonly gracePeriodEndsAt: Date | null;
  readonly now?: Date;
  readonly planFeatures: readonly PlanFeatureSpec[];
  readonly overrides?: ReadonlyArray<{
    readonly featureKey: EntitlementKey;
    readonly boolValue?: boolean | null;
    readonly limitValue?: bigint | null;
    readonly textValue?: string | null;
    readonly expiresAt?: Date | null;
  }>;
}

/**
 * Determines whether a subscription grants paid plan entitlements at `now`.
 * Expired trials, elapsed grace periods, canceled, or incomplete subscriptions fail safe to FREE.
 */
export const isSubscriptionEntitled = (params: {
  readonly status: SubscriptionStatus | null;
  readonly currentPeriodEnd: Date | null;
  readonly trialEndsAt: Date | null;
  readonly gracePeriodEndsAt: Date | null;
  readonly now: Date;
}): boolean => {
  if (!params.status) return false;
  switch (params.status) {
    case "ACTIVE":
      return !params.currentPeriodEnd || params.currentPeriodEnd.getTime() > params.now.getTime();
    case "TRIALING":
      return Boolean(params.trialEndsAt && params.trialEndsAt.getTime() > params.now.getTime());
    case "CANCEL_AT_PERIOD_END":
      return Boolean(
        params.currentPeriodEnd && params.currentPeriodEnd.getTime() > params.now.getTime(),
      );
    case "PAST_DUE":
      return Boolean(
        params.gracePeriodEndsAt && params.gracePeriodEndsAt.getTime() > params.now.getTime(),
      );
    case "INCOMPLETE":
    case "PAUSED":
    case "CANCELED":
    case "EXPIRED":
      return false;
  }
};

export const resolveEffectiveEntitlements = (
  input: EntitlementEvaluationInput,
): Map<EntitlementKey, NormalizedEntitlement> => {
  const now = input.now ?? new Date();
  const entitledToPlan = isSubscriptionEntitled({
    status: input.subscriptionStatus,
    currentPeriodEnd: input.currentPeriodEnd,
    trialEndsAt: input.trialEndsAt,
    gracePeriodEndsAt: input.gracePeriodEndsAt,
    now,
  });

  const activeFeatures =
    entitledToPlan && input.planFeatures.length > 0
      ? input.planFeatures
      : getDefaultFreePlanFeatures();
  const source: NormalizedEntitlement["source"] = entitledToPlan ? "PLAN" : "FALLBACK_FREE";

  const map = new Map<EntitlementKey, NormalizedEntitlement>();
  for (const f of activeFeatures) {
    map.set(f.featureKey, {
      featureKey: f.featureKey,
      allowed:
        f.valueType === "BOOLEAN"
          ? Boolean(f.boolValue)
          : f.valueType === "LIMIT"
            ? (f.limitValue ?? 0n) > 0n
            : Boolean(f.textValue),
      limit: f.limitValue ?? null,
      textValue: f.textValue ?? null,
      source,
    });
  }

  if (entitledToPlan && input.overrides) {
    for (const ov of input.overrides) {
      if (ov.expiresAt && ov.expiresAt.getTime() <= now.getTime()) continue;
      map.set(ov.featureKey, {
        featureKey: ov.featureKey,
        allowed:
          ov.boolValue !== undefined && ov.boolValue !== null
            ? ov.boolValue
            : ov.limitValue !== undefined && ov.limitValue !== null
              ? ov.limitValue > 0n
              : Boolean(ov.textValue),
        limit: ov.limitValue ?? null,
        textValue: ov.textValue ?? null,
        source: "OVERRIDE",
      });
    }
  }

  return map;
};
