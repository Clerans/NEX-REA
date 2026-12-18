import { appError } from "@nexvision/shared";
import type { SubscriptionStatus } from "./types.js";

export const VALID_SUBSCRIPTION_TRANSITIONS: Record<
  SubscriptionStatus,
  readonly SubscriptionStatus[]
> = {
  INCOMPLETE: ["TRIALING", "ACTIVE", "CANCELED", "EXPIRED"],
  TRIALING: ["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END", "CANCELED", "EXPIRED"],
  ACTIVE: ["ACTIVE", "PAST_DUE", "PAUSED", "CANCEL_AT_PERIOD_END", "CANCELED"],
  PAST_DUE: ["ACTIVE", "PAUSED", "CANCELED", "EXPIRED"],
  PAUSED: ["ACTIVE", "CANCELED", "EXPIRED"],
  CANCEL_AT_PERIOD_END: ["ACTIVE", "CANCELED", "EXPIRED"],
  CANCELED: ["ACTIVE", "EXPIRED"],
  EXPIRED: [],
};

export const canTransitionSubscription = (
  from: SubscriptionStatus,
  to: SubscriptionStatus,
): boolean => VALID_SUBSCRIPTION_TRANSITIONS[from].includes(to);

export const assertSubscriptionTransition = (
  from: SubscriptionStatus,
  to: SubscriptionStatus,
): void => {
  if (!canTransitionSubscription(from, to)) {
    throw appError(
      "CONFLICT",
      `Invalid subscription state transition from '${from}' to '${to}'.`,
      409,
    );
  }
};
