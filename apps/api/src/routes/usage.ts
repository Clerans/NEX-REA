import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { formatPicoUsdToFixed } from "@nexvision/conversations";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { PrismaMeteringRepository } from "../conversations/prismaMeteringRepository.js";
import {
  requireOrganizationPermission,
  requireWorkspacePermission,
} from "../middleware/authorize.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const createUsageRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly meteringRepo: PrismaMeteringRepository;
  readonly usageQuotaService: UsageQuotaService;
}): Router => {
  const { prisma, authenticate, meteringRepo, usageQuotaService } = params;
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

  router.get(
    "/workspaces/:workspaceId/usage/summary",
    requireWorkspacePermission(prisma, "usage:read"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const orgId = req.workspaceAccess!.organizationId;
      const [legacySummary, groupedEvents, quotaStatus] = await Promise.all([
        meteringRepo.getWorkspaceUsageSummary(workspaceId),
        prisma.usageEvent.groupBy({
          by: ["resourceType"],
          where: { workspaceId, isBillable: true },
          _sum: {
            quantity: true,
            estimatedCostPicoUsd: true,
            actualCostPicoUsd: true,
          },
          _count: { id: true },
        }),
        orgId ? usageQuotaService.getOrganizationQuotaStatus(orgId) : Promise.resolve(null),
      ]);

      res.status(200).json({
        workspaceId,
        organizationId: orgId,
        aiSummary: {
          ...legacySummary,
          totalEstimatedUsd: formatPicoUsdToFixed(BigInt(legacySummary.totalEstimatedPicoUsd)),
        },
        byResourceType: groupedEvents.map((g) => ({
          resourceType: g.resourceType,
          eventCount: g._count.id,
          totalQuantity: (g._sum.quantity ?? 0n).toString(),
          estimatedCostPicoUsd: (g._sum.estimatedCostPicoUsd ?? 0n).toString(),
          actualCostPicoUsd: g._sum.actualCostPicoUsd?.toString() ?? null,
        })),
        organizationQuotas: quotaStatus,
      });
    },
  );

  router.get(
    "/organizations/:orgId/usage",
    requireOrganizationPermission(prisma, "usage:read"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const [summary, quotas] = await Promise.all([
        usageQuotaService.getOrganizationUsageSummary(orgId),
        usageQuotaService.getOrganizationQuotaStatus(orgId),
      ]);
      res.status(200).json({ organizationId: orgId, summary, quotas });
    },
  );

  router.get(
    "/organizations/:orgId/usage/summary",
    requireOrganizationPermission(prisma, "usage:read"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const summary = await usageQuotaService.getOrganizationUsageSummary(orgId);
      res.status(200).json(summary);
    },
  );

  router.get(
    "/organizations/:orgId/usage/history",
    requireOrganizationPermission(prisma, "usage:read"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const { limit, offset } = historyQuerySchema.parse(req.query);
      const events = await usageQuotaService.getOrganizationUsageHistory(orgId, limit, offset);
      res.status(200).json({ organizationId: orgId, limit, offset, events });
    },
  );

  router.get(
    "/organizations/:orgId/usage/breakdown",
    requireOrganizationPermission(prisma, "usage:read"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const breakdown = await usageQuotaService.getOrganizationBreakdown(orgId);
      res.status(200).json({ organizationId: orgId, breakdown });
    },
  );

  router.get(
    "/organizations/:orgId/usage/quotas",
    requireOrganizationPermission(prisma, "usage:read"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const quotas = await usageQuotaService.getOrganizationQuotaStatus(orgId);
      res.status(200).json(quotas);
    },
  );

  router.post(
    "/organizations/:orgId/usage/reconcile",
    requireOrganizationPermission(prisma, "billing:manage"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const result = await usageQuotaService.reconcileOrganizationUsage(orgId);
      res.status(200).json(result);
    },
  );

  router.get("/users/me/usage", async (req, res) => {
    const userId = req.principal!.userId;
    const { limit, offset } = historyQuerySchema.parse(req.query);
    const [events, totals] = await Promise.all([
      prisma.usageEvent.findMany({
        where: { userId },
        orderBy: { occurredAt: "desc" },
        take: limit,
        skip: offset,
      }),
      prisma.usageEvent.aggregate({
        where: { userId, isBillable: true },
        _sum: {
          inputTokens: true,
          outputTokens: true,
          cachedTokens: true,
          estimatedCostPicoUsd: true,
          actualCostPicoUsd: true,
        },
        _count: { id: true },
      }),
    ]);

    res.status(200).json({
      userId,
      eventCount: totals._count.id,
      totals: {
        inputTokens: totals._sum.inputTokens ?? 0,
        outputTokens: totals._sum.outputTokens ?? 0,
        cachedTokens: totals._sum.cachedTokens ?? 0,
        estimatedCostPicoUsd: (totals._sum.estimatedCostPicoUsd ?? 0n).toString(),
        actualCostPicoUsd: totals._sum.actualCostPicoUsd?.toString() ?? null,
      },
      events: events.map((e) => ({
        ...e,
        quantity: e.quantity.toString(),
        estimatedCostPicoUsd: e.estimatedCostPicoUsd.toString(),
        actualCostPicoUsd: e.actualCostPicoUsd?.toString() ?? null,
        estimatedCostMinor: e.estimatedCostMinor.toString(),
        actualCostMinor: e.actualCostMinor?.toString() ?? null,
      })),
    });
  });

  return router;
};
