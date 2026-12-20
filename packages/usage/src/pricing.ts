import { appError } from "@nexvision/shared";
import type { UsagePricingRecord } from "./types.js";

const PICO_PER_CENT = 10_000_000_000n; // 1 USD cent = 10^-2 USD = 10^10 pico-USD

export const DEFAULT_USAGE_PRICING_VERSION = "2026-12-v1";

/**
 * Versioned model pricing registry in micro-USD per 1M tokens.
 * Because 1 micro-USD / 1M tokens = 1 pico-USD/token, token * micros = exact pico-USD.
 */
export const DEFAULT_PRICING_RECORDS: readonly UsagePricingRecord[] = [
  {
    provider: "openai",
    model: "gpt-4.1",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 2_000_000n,
    outputPer1MTokensMicros: 8_000_000n,
    cachedPer1MTokensMicros: 500_000n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "openai",
    model: "gpt-4.1-mini",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 400_000n,
    outputPer1MTokensMicros: 1_600_000n,
    cachedPer1MTokensMicros: 100_000n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 3_000_000n,
    outputPer1MTokensMicros: 15_000_000n,
    cachedPer1MTokensMicros: 300_000n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 3_000_000n,
    outputPer1MTokensMicros: 15_000_000n,
    cachedPer1MTokensMicros: 300_000n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 800_000n,
    outputPer1MTokensMicros: 4_000_000n,
    cachedPer1MTokensMicros: 80_000n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 150_000n,
    outputPer1MTokensMicros: 600_000n,
    cachedPer1MTokensMicros: 37_500n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "gemini",
    model: "gemini-2.5-pro",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 1_250_000n,
    outputPer1MTokensMicros: 10_000_000n,
    cachedPer1MTokensMicros: 312_500n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "configurable-default-catalog",
  },
  {
    provider: "ollama",
    model: "*",
    pricingVersion: DEFAULT_USAGE_PRICING_VERSION,
    inputPer1MTokensMicros: 0n,
    outputPer1MTokensMicros: 0n,
    cachedPer1MTokensMicros: 0n,
    currency: "USD",
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    sourceRef: "local-self-hosted-zero-provider-fee",
  },
];

export const resolvePricingRecord = (
  provider: string,
  model: string,
  catalog: readonly UsagePricingRecord[] = DEFAULT_PRICING_RECORDS,
): UsagePricingRecord | null => {
  const exact = catalog.find(
    (p) => p.provider.toLowerCase() === provider.toLowerCase() && p.model === model,
  );
  if (exact) return exact;
  const wildcard = catalog.find(
    (p) => p.provider.toLowerCase() === provider.toLowerCase() && p.model === "*",
  );
  return wildcard ?? null;
};

/**
 * Computes exact BigInt pico-USD and minor-unit cents (rounded up when non-zero) without floats.
 * If pricing is unknown, returns `costKnown: false` with 0n rather than fabricating a rate.
 */
export const computeTokenCostBigInt = (params: {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number;
  readonly pricing: UsagePricingRecord | null;
}): {
  readonly costKnown: boolean;
  readonly pricingVersion: string | null;
  readonly estimatedCostPicoUsd: bigint;
  readonly estimatedCostMinor: bigint;
  readonly currency: string;
} => {
  if (params.inputTokens < 0 || params.outputTokens < 0 || (params.cachedTokens ?? 0) < 0) {
    throw appError("VALIDATION_ERROR", "Token counts cannot be negative.", 400);
  }
  if (!params.pricing) {
    return {
      costKnown: false,
      pricingVersion: null,
      estimatedCostPicoUsd: 0n,
      estimatedCostMinor: 0n,
      currency: "USD",
    };
  }
  const cached = Math.min(params.inputTokens, params.cachedTokens ?? 0);
  const nonCached = params.inputTokens - cached;

  const pico =
    BigInt(nonCached) * params.pricing.inputPer1MTokensMicros +
    BigInt(cached) * params.pricing.cachedPer1MTokensMicros +
    BigInt(params.outputTokens) * params.pricing.outputPer1MTokensMicros;

  const minor = pico === 0n ? 0n : (pico + PICO_PER_CENT - 1n) / PICO_PER_CENT;

  return {
    costKnown: true,
    pricingVersion: params.pricing.pricingVersion,
    estimatedCostPicoUsd: pico,
    estimatedCostMinor: minor,
    currency: params.pricing.currency,
  };
};
