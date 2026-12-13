import { Router, type RequestHandler } from "express";
import { formatPicoUsdToFixed } from "@nexvision/conversations";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { PrismaMeteringRepository } from "../conversations/prismaMeteringRepository.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";

export const createUsageRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly meteringRepo: PrismaMeteringRepository;
}): Router => {
  const { prisma, authenticate, meteringRepo } = params;
  const router = Router();

  router.use(authenticate);

  router.get(
    "/workspaces/:workspaceId/usage",
    requireWorkspacePermission(prisma, "usage:read"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const [summary, recentRecords, dailyAnalytics] = await Promise.all([
        meteringRepo.getWorkspaceUsageSummary(workspaceId),
        prisma.billingUsageRecord.findMany({
          where: { workspaceId },
          orderBy: { recordedAt: "desc" },
          take: 50,
        }),
        prisma.usageAnalyticsDaily.findMany({
          where: { workspaceId },
          orderBy: { day: "desc" },
          take: 30,
        }),
      ]);

      res.status(200).json({
        summary: {
          ...summary,
          totalEstimatedUsd: formatPicoUsdToFixed(BigInt(summary.totalEstimatedPicoUsd)),
        },
        recentBillingRecords: recentRecords.map((r) => ({
          id: r.id,
          userId: r.userId,
          workspaceId: r.workspaceId,
          organizationId: r.organizationId,
          conversationId: r.conversationId,
          generationId: r.generationId,
          providerSlug: r.providerSlug,
          modelId: r.modelId,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          cachedTokens: r.cachedTokens,
          reasoningTokens: r.reasoningTokens,
          providerCostPicoUsd: r.providerCostPicoUsd?.toString() ?? null,
          estimatedCostPicoUsd: r.estimatedCostPicoUsd.toString(),
          estimatedCostUsd: formatPicoUsdToFixed(r.estimatedCostPicoUsd),
          currency: r.currency,
          billingMetadata: r.billingMetadataJson,
          recordedAt: r.recordedAt,
        })),
        dailyAnalytics: dailyAnalytics.map((d) => ({
          id: d.id,
          day: d.day,
          providerSlug: d.providerSlug,
          modelId: d.modelId,
          requestCount: d.requestCount,
          totalInputTokens: d.totalInputTokens.toString(),
          totalOutputTokens: d.totalOutputTokens.toString(),
          totalCachedTokens: d.totalCachedTokens.toString(),
          totalEstimatedPicoUsd: d.totalEstimatedPicoUsd.toString(),
          totalEstimatedUsd: formatPicoUsdToFixed(d.totalEstimatedPicoUsd),
        })),
      });
    },
  );

  return router;
};
