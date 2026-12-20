import { describe, expect, it } from "vitest";
import {
  aggregateRootExecutionUsage,
  computeTokenCostBigInt,
  evaluateQuotaPolicy,
  getUtcMonthPeriod,
  reconcileUsageAggregates,
  resolvePricingRecord,
} from "./index.js";

describe("@nexvision/usage Unit Tests", () => {
  it("resolves versioned pricing and computes exact BigInt costs without floats", () => {
    const pricing = resolvePricingRecord("openai", "gpt-4.1");
    expect(pricing).not.toBeNull();

    const res = computeTokenCostBigInt({
      inputTokens: 10_000,
      outputTokens: 2_000,
      cachedTokens: 2_000,
      pricing,
    });
    expect(res.costKnown).toBe(true);
    // (8000 * 2_000_000) + (2000 * 500_000) + (2000 * 8_000_000) = 33_000_000_000 picoUSD = 4 cents rounded up
    expect(res.estimatedCostPicoUsd).toBe(33_000_000_000n);
    expect(res.estimatedCostMinor).toBe(4n);

    const unknown = computeTokenCostBigInt({
      inputTokens: 100,
      outputTokens: 50,
      pricing: null,
    });
    expect(unknown.costKnown).toBe(false);
    expect(unknown.estimatedCostPicoUsd).toBe(0n);
  });

  it("prevents double-counting when aggregating root & child agent events", () => {
    const agg = aggregateRootExecutionUsage(
      [
        {
          rootExecutionId: "root-1",
          operationId: "step-1",
          idempotencyKey: "k-1",
          isBillable: true,
          inputTokens: 500,
          outputTokens: 100,
          cachedTokens: 0,
          estimatedCostPicoUsd: 1_000_000_000n,
          quantity: 600n,
          resourceType: "AI_TOKENS",
        },
        {
          rootExecutionId: "root-1",
          operationId: "tool-1",
          idempotencyKey: "k-2",
          isBillable: true,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          estimatedCostPicoUsd: 0n,
          quantity: 1n,
          resourceType: "TOOL_EXECUTION",
        },
        // Non-billable parent summary must NOT double-count child tokens
        {
          rootExecutionId: "root-1",
          operationId: "root-1",
          idempotencyKey: "k-summary",
          isBillable: false,
          inputTokens: 500,
          outputTokens: 100,
          cachedTokens: 0,
          estimatedCostPicoUsd: 1_000_000_000n,
          quantity: 600n,
          resourceType: "AI_TOKENS",
        },
      ],
      "root-1",
    );

    expect(agg.billableEventCount).toBe(2);
    expect(agg.totalInputTokens).toBe(500);
    expect(agg.totalOutputTokens).toBe(100);
    expect(agg.toolExecutionCount).toBe(1);
    expect(agg.totalEstimatedCostPicoUsd).toBe(1_000_000_000n);
  });

  it("evaluates hard/soft quotas, UTC periods, and reconciliation discrepancies", () => {
    const period = getUtcMonthPeriod(new Date("2026-12-20T10:00:00Z"));
    expect(period.start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(period.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");

    const warn = evaluateQuotaPolicy({
      hardLimit: 100n,
      used: 70n,
      reserved: 10n,
      requested: 5n,
    });
    expect(warn.allowed).toBe(true);
    expect(warn.softWarningTriggered).toBe(true);
    expect(warn.remaining).toBe(15n);

    const blocked = evaluateQuotaPolicy({
      hardLimit: 100n,
      used: 90n,
      reserved: 8n,
      requested: 5n,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(2n);

    const rec = reconcileUsageAggregates([
      { resourceType: "AI_TOKENS", eventQuantity: 1000n, aggregateQuantity: 1000n },
      { resourceType: "TOOL_EXECUTION", eventQuantity: 5n, aggregateQuantity: 4n },
    ]);
    expect(rec.matched).toBe(false);
    expect(rec.discrepancies.length).toBe(1);
  });
});
