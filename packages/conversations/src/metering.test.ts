import { describe, expect, it } from "vitest";
import {
  calculateEstimatedCostPicoUsd,
  formatPicoUsdToFixed,
  MeteringService,
  microsToPicoUsd,
} from "./metering.js";
import type { BillingUsageInsert, MeteringRepository } from "./ports.js";

describe("MeteringService exact BigInt financial arithmetic", () => {
  it("computes exact pico-USD costs without floating-point errors", () => {
    // 1M input = $3.00 (3_000_000 micros), cached = $0.30 (300_000 micros), output = $15.00 (15_000_000 micros)
    const pricing = {
      inputPer1MTokensMicros: 3_000_000,
      cachedInputPer1MTokensMicros: 300_000,
      outputPer1MTokensMicros: 15_000_000,
    };

    const pico = calculateEstimatedCostPicoUsd(
      {
        inputTokens: 1000,
        cachedInputTokens: 400,
        outputTokens: 200,
        reasoningTokens: 50,
      },
      pricing,
    );

    // Non-cached input: 600 * 3_000_000 = 1_800_000_000 pico ($0.0018)
    // Cached input: 400 * 300_000 = 120_000_000 pico ($0.00012)
    // Output + reasoning: 250 * 15_000_000 = 3_750_000_000 pico ($0.00375)
    // Total: 5_670_000_000 pico = $0.005670
    expect(pico).toBe(5_670_000_000n);
    expect(formatPicoUsdToFixed(pico, 6)).toBe("0.005670");
    expect(microsToPicoUsd(270)).toBe(270_000_000n);
  });

  it("persists immutable billing records and separate rollup metadata", async () => {
    const recorded: BillingUsageInsert[] = [];
    const repo: MeteringRepository = {
      recordBillingUsageAndRollup: async (input) => {
        recorded.push(input);
      },
      getWorkspaceUsageSummary: async () => ({
        totalRequests: 1,
        totalInputTokens: "100",
        totalOutputTokens: "50",
        totalCachedTokens: "0",
        totalEstimatedPicoUsd: "1000",
      }),
    };

    const svc = new MeteringService(repo);
    const res = await svc.recordGenerationUsage({
      userId: "u1",
      workspaceId: "w1",
      organizationId: null,
      conversationId: "c1",
      generationId: "g1",
      providerSlug: "openrouter",
      modelId: "anthropic/claude-sonnet-4.5",
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        providerReportedCostMicros: 270,
      },
      pricing: {
        inputPer1MTokensMicros: 3_000_000,
        outputPer1MTokensMicros: 15_000_000,
      },
    });

    expect(res.providerCostPicoUsd).toBe(270_000_000n);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.currency).toBe("USD");
  });
});
