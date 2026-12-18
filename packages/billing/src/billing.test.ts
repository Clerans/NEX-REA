import { describe, expect, it } from "vitest";
import {
  assertRefundWithinBalance,
  assertSubscriptionTransition,
  calculateInvoiceTotals,
  canTransitionSubscription,
  computeBasisPointsAmount,
  DEFAULT_PLAN_CATALOG,
  formatInvoiceNumber,
  formatMinorUnits,
  LocalTestPaymentAdapter,
  multiplyMinorUnits,
  reconcilePayments,
  resolveEffectiveEntitlements,
  signWebhookPayloadForTest,
} from "./index.js";

describe("@nexvision/billing Unit Tests", () => {
  it("seeds all 6 configurable SaaS plans", () => {
    expect(DEFAULT_PLAN_CATALOG.map((p) => p.tier)).toEqual([
      "FREE",
      "STARTER",
      "PRO",
      "TEAM",
      "BUSINESS",
      "ENTERPRISE",
    ]);
  });

  it("computes exact BigInt minor-unit money, tax, discounts, and refunds", () => {
    expect(multiplyMinorUnits(4900n, 3)).toBe(14700n);
    expect(computeBasisPointsAmount(10000n, 825)).toBe(825n);
    expect(formatMinorUnits(14700n)).toBe("147.00");
    expect(formatInvoiceNumber(2026, 42)).toBe("NV-2026-000042");

    const totals = calculateInvoiceTotals(
      [
        { description: "Pro Monthly", quantity: 1, unitAmountMinor: 4900n, lineType: "CHARGE" },
        { description: "Promo", quantity: 1, unitAmountMinor: 900n, lineType: "DISCOUNT" },
      ],
      { rateBasisPoints: 1000, taxLabel: "VAT" },
    );
    expect(totals.subtotalMinor).toBe(4900n);
    expect(totals.discountMinor).toBe(900n);
    expect(totals.taxMinor).toBe(400n);
    expect(totals.totalMinor).toBe(4400n);

    expect(
      assertRefundWithinBalance({
        paymentAmountMinor: 4400n,
        alreadyRefundedMinor: 1000n,
        requestedRefundMinor: 3400n,
      }),
    ).toBe(4400n);
    expect(() =>
      assertRefundWithinBalance({
        paymentAmountMinor: 4400n,
        alreadyRefundedMinor: 4000n,
        requestedRefundMinor: 500n,
      }),
    ).toThrow(/exceeds refundable balance/i);
  });

  it("enforces subscription lifecycle state machine transitions", () => {
    expect(canTransitionSubscription("INCOMPLETE", "ACTIVE")).toBe(true);
    expect(canTransitionSubscription("TRIALING", "PAST_DUE")).toBe(true);
    expect(canTransitionSubscription("EXPIRED", "ACTIVE")).toBe(false);
    expect(() => assertSubscriptionTransition("EXPIRED", "ACTIVE")).toThrow();
  });

  it("resolves entitlements safely across active, grace, expired, and override states", () => {
    const now = new Date("2026-12-19T00:00:00Z");
    const proFeatures = DEFAULT_PLAN_CATALOG.find((p) => p.tier === "PRO")!.features;

    // Active Pro gives coding workspace
    const activeMap = resolveEffectiveEntitlements({
      subscriptionStatus: "ACTIVE",
      currentPeriodEnd: new Date("2027-01-19T00:00:00Z"),
      trialEndsAt: null,
      gracePeriodEndsAt: null,
      now,
      planFeatures: proFeatures,
    });
    expect(activeMap.get("coding.workspace")?.allowed).toBe(true);

    // Expired PAST_DUE grace falls back safely to FREE
    const expiredGrace = resolveEffectiveEntitlements({
      subscriptionStatus: "PAST_DUE",
      currentPeriodEnd: new Date("2026-12-10T00:00:00Z"),
      trialEndsAt: null,
      gracePeriodEndsAt: new Date("2026-12-18T00:00:00Z"),
      now,
      planFeatures: proFeatures,
    });
    expect(expiredGrace.get("coding.workspace")?.allowed).toBe(false);
    expect(expiredGrace.get("coding.workspace")?.source).toBe("FALLBACK_FREE");

    // Enterprise override takes precedence on active plan
    const overrideMap = resolveEffectiveEntitlements({
      subscriptionStatus: "ACTIVE",
      currentPeriodEnd: new Date("2027-01-19T00:00:00Z"),
      trialEndsAt: null,
      gracePeriodEndsAt: null,
      now,
      planFeatures: proFeatures,
      overrides: [{ featureKey: "projects.max", limitValue: 9999n }],
    });
    expect(overrideMap.get("projects.max")?.limit).toBe(9999n);
    expect(overrideMap.get("projects.max")?.source).toBe("OVERRIDE");
  });

  it("verifies HMAC webhook signatures, rejects replays/forgeries, and detects reconciliation discrepancies", () => {
    const adapter = new LocalTestPaymentAdapter();
    const secret = "whsec_test_secret_123";
    const now = new Date("2026-12-19T00:00:00Z");
    const ts = Math.floor(now.getTime() / 1000);
    const body = JSON.stringify({
      id: "evt_1",
      type: "payment.succeeded",
      invoiceId: "inv_1",
      externalPaymentId: "test_pay_1",
    });
    const sig = signWebhookPayloadForTest(body, secret, ts);

    const normalized = adapter.verifyAndNormalizeWebhook({
      rawBody: body,
      signatureHeader: sig,
      timestampHeader: String(ts),
      webhookSecret: secret,
      now,
    });
    expect(normalized.eventType).toBe("payment.succeeded");
    expect(normalized.externalEventId).toBe("evt_1");

    // Forged signature rejected
    expect(() =>
      adapter.verifyAndNormalizeWebhook({
        rawBody: body,
        signatureHeader: "sha256=" + "0".repeat(64),
        timestampHeader: String(ts),
        webhookSecret: secret,
        now,
      }),
    ).toThrow(/Invalid webhook signature/i);

    // Stale timestamp rejected (replay protection)
    expect(() =>
      adapter.verifyAndNormalizeWebhook({
        rawBody: body,
        signatureHeader: sig,
        timestampHeader: String(ts - 600),
        webhookSecret: secret,
        now,
      }),
    ).toThrow(/replay window/i);

    const rec = reconcilePayments(
      [
        {
          paymentId: "p1",
          externalPaymentId: "ext_1",
          status: "SUCCEEDED",
          amountMinor: 4900n,
          currency: "USD",
        },
        {
          paymentId: "p2",
          externalPaymentId: "ext_2",
          status: "PENDING",
          amountMinor: 4900n,
          currency: "USD",
        },
      ],
      [
        { externalPaymentId: "ext_1", status: "SUCCEEDED", amountMinor: 4900n, currency: "USD" },
        { externalPaymentId: "ext_2", status: "FAILED", amountMinor: 4900n, currency: "USD" },
      ],
    );
    expect(rec.matchedCount).toBe(1);
    expect(rec.discrepancies.length).toBe(1);
    expect(rec.discrepancies[0]?.kind).toBe("STATUS_MISMATCH");
  });
});
