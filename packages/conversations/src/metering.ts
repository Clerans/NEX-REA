import type { ModelPricingMicros, NormalizedUsage } from "@nexvision/providers";
import type { MeteringRepository } from "./ports.js";

const PICO_PER_USD = 1_000_000_000_000n;
const PICO_PER_MICRO = 1_000_000n;

/**
 * Exact BigInt financial calculation in pico-USD (1 USD = 10^12 pico-USD).
 * Zero floating-point arithmetic is used.
 * Since `inputPer1MTokensMicros` is micro-USD (10^-6 USD) per 10^6 tokens:
 *   1 token price in pico-USD = (micros * 10^6 pico/micro) / 10^6 tokens = micros!
 */
export const calculateEstimatedCostPicoUsd = (
  usage: NormalizedUsage,
  pricing?: ModelPricingMicros,
): bigint => {
  if (!pricing) return 0n;

  const nonCachedInput = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const inputPico = BigInt(nonCachedInput) * BigInt(pricing.inputPer1MTokensMicros);
  const cachedRate = pricing.cachedInputPer1MTokensMicros ?? pricing.inputPer1MTokensMicros;
  const cachedPico = BigInt(Math.max(0, usage.cachedInputTokens)) * BigInt(cachedRate);
  const outputPico =
    BigInt(Math.max(0, usage.outputTokens + usage.reasoningTokens)) *
    BigInt(pricing.outputPer1MTokensMicros);

  return inputPico + cachedPico + outputPico;
};

export const microsToPicoUsd = (micros: number): bigint => {
  if (!Number.isFinite(micros) || micros < 0) return 0n;
  return BigInt(Math.round(micros)) * PICO_PER_MICRO;
};

export const formatPicoUsdToFixed = (picoUsd: bigint, decimals = 6): string => {
  const negative = picoUsd < 0n;
  const abs = negative ? -picoUsd : picoUsd;
  const whole = abs / PICO_PER_USD;
  const rem = abs % PICO_PER_USD;
  const scale = 10n ** BigInt(12 - decimals);
  const frac = (rem / scale).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
};

export class MeteringService {
  constructor(private readonly repo: MeteringRepository) {}

  public async recordGenerationUsage(params: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly conversationId: string;
    readonly generationId: string;
    readonly providerSlug: string;
    readonly modelId: string;
    readonly usage: NormalizedUsage;
    readonly pricing?: ModelPricingMicros;
    readonly billingMetadata?: Record<string, unknown>;
  }): Promise<{
    readonly estimatedCostPicoUsd: bigint;
    readonly providerCostPicoUsd: bigint | null;
    readonly formattedEstimatedUsd: string;
  }> {
    const estimatedCostPicoUsd = calculateEstimatedCostPicoUsd(params.usage, params.pricing);
    const providerCostPicoUsd =
      params.usage.providerReportedCostMicros !== undefined
        ? microsToPicoUsd(params.usage.providerReportedCostMicros)
        : null;

    await this.repo.recordBillingUsageAndRollup({
      userId: params.userId,
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      conversationId: params.conversationId,
      generationId: params.generationId,
      providerSlug: params.providerSlug,
      modelId: params.modelId,
      inputTokens: params.usage.inputTokens,
      outputTokens: params.usage.outputTokens,
      cachedTokens: params.usage.cachedInputTokens,
      reasoningTokens: params.usage.reasoningTokens,
      providerCostPicoUsd,
      estimatedCostPicoUsd,
      currency: "USD",
      billingMetadata: {
        ...(params.billingMetadata ?? {}),
        pricingApplied: params.pricing ?? null,
      },
    });

    return {
      estimatedCostPicoUsd,
      providerCostPicoUsd,
      formattedEstimatedUsd: formatPicoUsdToFixed(estimatedCostPicoUsd),
    };
  }
}
