import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { BrowserResearchRunner, DEFAULT_BROWSER_RESEARCH_POLICY } from "@nexvision/browser";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { assertPermission, resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const startResearchSchema = z.object({
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  query: z.string().trim().min(2).max(1000),
  seedUrls: z.array(z.string().url()).min(1).max(5),
  followSameOriginLinks: z.boolean().default(false),
  maxPages: z.number().int().min(1).max(5).default(3),
  saveToProjectMemory: z.boolean().default(false),
  testAllowLocalhost: z.boolean().default(false),
});

export const createResearchRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly config: AppConfig;
  readonly usageQuotaService?: UsageQuotaService;
}): Router => {
  const { prisma, authenticate, config, usageQuotaService } = params;
  const router = Router();
  router.use(authenticate);

  const runner = new BrowserResearchRunner(DEFAULT_BROWSER_RESEARCH_POLICY);

  router.post("/research", async (req, res) => {
    if (!config.enableBrowserResearch) {
      throw appError("FORBIDDEN", "Controlled browser research is disabled in this environment.", 403);
    }
    const input = startResearchSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "research:run");

    if (input.projectId) {
      const projAccess = await resolveProjectAccess(prisma, req.principal!.userId, input.projectId);
      if (projAccess.project.workspaceId !== access.workspaceId) {
        throw appError("FORBIDDEN", "Project does not belong to workspace.", 403);
      }
    }

    // Only allow localhost in explicit non-production tests
    const allowLocal = config.nodeEnv !== "production" && input.testAllowLocalhost;
    const opId = randomUUID();
    let reservationId: string | null = null;
    if (usageQuotaService && access.organizationId) {
      const reserved = await usageQuotaService.reserveQuota({
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        resourceType: "BROWSER_RESEARCH",
        unit: "EXECUTION",
        requestedQuantity: 1n,
        idempotencyKey: `research:${opId}`,
      });
      reservationId = reserved.reservationId;
    }

    const session = await prisma.browserSession.create({
      data: {
        workspaceId: access.workspaceId,
        projectId: input.projectId ?? null,
        createdById: req.principal!.userId,
        query: input.query,
        status: "RUNNING",
        maxPages: input.maxPages,
      },
    });

    try {
      const report = await runner.runResearch({
        query: input.query,
        seedUrls: input.seedUrls,
        followSameOriginLinks: input.followSameOriginLinks,
        policyOverrides: {
          maxPages: input.maxPages,
          testAllowLocalhost: allowLocal,
        },
      });

      for (const s of report.sources) {
        const srcRow = await prisma.researchSource.create({
          data: {
            sessionId: session.id,
            workspaceId: access.workspaceId,
            url: s.url.slice(0, 2048),
            title: s.title.slice(0, 300),
            statusCode: s.statusCode,
            contentHash: s.contentHash || "none",
            retrievalStatus: s.retrievalStatus,
            errorMessage: s.errorMessage ?? null,
          },
        });
        if (s.excerpt) {
          await prisma.researchEvidence.create({
            data: {
              sessionId: session.id,
              sourceId: srcRow.id,
              workspaceId: access.workspaceId,
              excerpt: s.excerpt,
              locationHint: s.url.slice(0, 200),
            },
          });
        }
      }

      const updated = await prisma.browserSession.update({
        where: { id: session.id },
        data: {
          status: "COMPLETED",
          pagesVisited: report.pagesVisited,
          finalReport: report.summaryMarkdown,
          completedAt: new Date(),
        },
        include: { sources: true, evidences: true },
      });

      if (input.saveToProjectMemory && input.projectId) {
        await prisma.projectMemory.create({
          data: {
            workspaceId: access.workspaceId,
            projectId: input.projectId,
            createdById: req.principal!.userId,
            memoryType: "RESEARCH_EVIDENCE",
            status: "APPROVED",
            title: `Research: ${input.query.slice(0, 120)}`,
            content: report.summaryMarkdown.slice(0, 8000),
            sourceRef: `research_session:${session.id}`,
          },
        });
      }

      if (usageQuotaService && access.organizationId && reservationId) {
        await usageQuotaService.commitQuota(reservationId, {
          organizationId: access.organizationId,
          workspaceId: access.workspaceId,
          userId: req.principal!.userId,
          actorType: "USER",
          actorId: req.principal!.userId,
          rootExecutionId: session.id,
          operationId: session.id,
          idempotencyKey: `research:${opId}`,
          resourceType: "BROWSER_RESEARCH",
          operation: "browser.research",
          quantity: 1n,
          unit: "EXECUTION",
          estimatedCostPicoUsd: 0n,
          estimatedCostMinor: 0n,
          currency: "USD",
          isBillable: true,
          metadata: {
            pagesVisited: report.pagesVisited,
            sourcesCount: report.sources.length,
          },
        });
      }

      res.status(201).json({ session: updated });
    } catch (err) {
      if (usageQuotaService && reservationId) {
        await usageQuotaService.releaseQuota(reservationId).catch(() => undefined);
      }
      const msg = err instanceof Error ? err.message : "Browser research failed.";
      await prisma.browserSession.update({
        where: { id: session.id },
        data: { status: "FAILED", errorMessage: msg, completedAt: new Date() },
      });
      throw err;
    }
  });

  router.get("/research", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "agent:read");

    const sessions = await prisma.browserSession.findMany({
      where: { workspaceId: access.workspaceId },
      include: { _count: { select: { sources: true, evidences: true } } },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.status(200).json({ sessions });
  });

  router.get("/research/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const session = await prisma.browserSession.findUnique({
      where: { id },
      include: { sources: true, evidences: true },
    });
    if (!session) throw appError("NOT_FOUND", "Research session not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, session.workspaceId);
    assertPermission(access.permissions, "agent:read");
    res.status(200).json({ session });
  });

  router.get("/research/:id/sources", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const session = await prisma.browserSession.findUnique({ where: { id }, include: { sources: true } });
    if (!session) throw appError("NOT_FOUND", "Research session not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, session.workspaceId);
    assertPermission(access.permissions, "agent:read");
    res.status(200).json({ sources: session.sources });
  });

  router.get("/research/:id/report", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const session = await prisma.browserSession.findUnique({ where: { id } });
    if (!session) throw appError("NOT_FOUND", "Research session not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, session.workspaceId);
    assertPermission(access.permissions, "agent:read");
    res.status(200).json({
      sessionId: session.id,
      status: session.status,
      pagesVisited: session.pagesVisited,
      report: session.finalReport,
    });
  });

  return router;
};
