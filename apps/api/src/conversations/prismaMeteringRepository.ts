import type { BillingUsageInsert, MeteringRepository } from "@nexvision/conversations";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

export class PrismaMeteringRepository implements MeteringRepository {
  constructor(private readonly prisma: PrismaClient) {}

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
