import type { BillingUsageInsert, MeteringRepository } from "@nexvision/conversations";
import { computeTokenCostBigInt, resolvePricingRecord } from "@nexvision/usage";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const PICO_PER_CENT = 10_000_000_000n;

export class PrismaMeteringRepository implements MeteringRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly usageQuotaService?: UsageQuotaService,
  ) {}

  public async recordBillingUsageAndRollup(input: BillingUsageInsert): Promise<void> {
    const now = new Date();
    const dayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    await this.prisma.$transaction(async (tx) => {
      // Idempotent guard on generationId so replayed events never double-bill
      const existing = await tx.billingUsageRecord.findUnique({
        where: { generationId: input.generationId },
      });
      if (existing) return;

      await tx.billingUsageRecord.create({
        data: {
          userId: input.userId,
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          conversationId: input.conversationId,
          generationId: input.generationId,
          providerSlug: input.providerSlug,
          modelId: input.modelId,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          cachedTokens: input.cachedTokens,
          reasoningTokens: input.reasoningTokens,
          providerCostPicoUsd: input.providerCostPicoUsd,
          estimatedCostPicoUsd: input.estimatedCostPicoUsd,
          currency: input.currency,
          billingMetadataJson: input.billingMetadata as Prisma.InputJsonValue,
        },
      });

      await tx.usageAnalyticsDaily.upsert({
        where: {
          workspaceId_day_providerSlug_modelId: {
            workspaceId: input.workspaceId,
            day: dayUtc,
            providerSlug: input.providerSlug,
            modelId: input.modelId,
          },
        },
        create: {
          workspaceId: input.workspaceId,
          day: dayUtc,
          providerSlug: input.providerSlug,
          modelId: input.modelId,
          requestCount: 1,
          totalInputTokens: BigInt(input.inputTokens),
          totalOutputTokens: BigInt(input.outputTokens),
          totalCachedTokens: BigInt(input.cachedTokens),
          totalEstimatedPicoUsd: input.estimatedCostPicoUsd,
        },
        update: {
          requestCount: { increment: 1 },
          totalInputTokens: { increment: BigInt(input.inputTokens) },
          totalOutputTokens: { increment: BigInt(input.outputTokens) },
          totalCachedTokens: { increment: BigInt(input.cachedTokens) },
          totalEstimatedPicoUsd: { increment: input.estimatedCostPicoUsd },
        },
      });
    });

    if (this.usageQuotaService && input.organizationId) {
      const period = await this.usageQuotaService.resolveBillingPeriod(input.organizationId, now);
      const pricing = resolvePricingRecord(input.providerSlug, input.modelId);
      const costCalc = computeTokenCostBigInt({
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        cachedTokens: input.cachedTokens,
        pricing,
      });
      const estimatedPico =
        input.estimatedCostPicoUsd > 0n ? input.estimatedCostPicoUsd : costCalc.estimatedCostPicoUsd;
      const estimatedMinor =
        estimatedPico === 0n ? 0n : (estimatedPico + PICO_PER_CENT - 1n) / PICO_PER_CENT;
      const actualMinor =
        input.providerCostPicoUsd !== null && input.providerCostPicoUsd !== undefined
          ? input.providerCostPicoUsd === 0n
            ? 0n
            : (input.providerCostPicoUsd + PICO_PER_CENT - 1n) / PICO_PER_CENT
          : null;

      await this.usageQuotaService.recordUsageEvent({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        actorType: "USER",
        actorId: input.userId,
        operationId: input.generationId,
        idempotencyKey: `ai:gen:${input.generationId}`,
        resourceType: "AI_TOKENS",
        operation: "conversation.generation",
        provider: input.providerSlug,
        model: input.modelId,
        pricingVersion: costCalc.pricingVersion,
        quantity: BigInt(input.inputTokens + input.outputTokens),
        unit: "TOKEN",
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        cachedTokens: input.cachedTokens,
        estimatedCostPicoUsd: estimatedPico,
        actualCostPicoUsd: input.providerCostPicoUsd,
        estimatedCostMinor: estimatedMinor,
        actualCostMinor: actualMinor,
        currency: input.currency,
        isBillable: true,
        billingPeriodStart: period.start,
        billingPeriodEnd: period.end,
        metadata: {
          conversationId: input.conversationId,
          reasoningTokens: input.reasoningTokens,
          costKnown: costCalc.costKnown || input.estimatedCostPicoUsd > 0n,
        },
        occurredAt: now,
      });
    }
  }

  public async getWorkspaceUsageSummary(workspaceId: string) {
    const agg = await this.prisma.usageAnalyticsDaily.aggregate({
      where: { workspaceId },
      _sum: {
        requestCount: true,
        totalInputTokens: true,
        totalOutputTokens: true,
        totalCachedTokens: true,
        totalEstimatedPicoUsd: true,
      },
    });

    return {
      totalRequests: agg._sum.requestCount ?? 0,
      totalInputTokens: (agg._sum.totalInputTokens ?? 0n).toString(),
      totalOutputTokens: (agg._sum.totalOutputTokens ?? 0n).toString(),
      totalCachedTokens: (agg._sum.totalCachedTokens ?? 0n).toString(),
      totalEstimatedPicoUsd: (agg._sum.totalEstimatedPicoUsd ?? 0n).toString(),
    };
  }
}
