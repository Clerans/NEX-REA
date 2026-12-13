import { randomUUID } from "node:crypto";
import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { formatSseEvent } from "@nexvision/conversations";
import { wrapUntrustedKnowledge } from "@nexvision/agents";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";
import type { HybridRetrievalService } from "../knowledge/hybridRetrievalService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createRunSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
  taskPrompt: z.string().trim().min(1).max(32_000),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  mode: z.enum(["manual", "auto"]).default("auto"),
  provider: z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]).optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
  credentialId: z.string().uuid().optional(),
  budgets: z
    .object({
      maxSteps: z.number().int().min(1).max(20).optional(),
      maxToolCalls: z.number().int().min(1).max(30).optional(),
      maxRuntimeMs: z.number().int().min(5000).max(300_000).optional(),
      maxInputTokens: z.number().int().min(1000).max(250_000).optional(),
      maxOutputTokens: z.number().int().min(500).max(64_000).optional(),
      maxCostPicoUsd: z.string().regex(/^\d+$/).optional(),
    })
    .optional(),
});

const serializeRun = (r: {
  id: string;
  workspaceId: string;
  organizationId: string | null;
  projectId: string | null;
  conversationId: string | null;
  createdById: string;
  taskPrompt: string;
  status: string;
  providerSlug: string | null;
  modelId: string | null;
  currentStep: number;
  finalResponse: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  budget?: {
    maxSteps: number;
    usedSteps: number;
    maxToolCalls: number;
    usedToolCalls: number;
    maxModelCalls: number;
    usedModelCalls: number;
    maxInputTokens: number;
    usedInputTokens: number;
    maxOutputTokens: number;
    usedOutputTokens: number;
    maxCostPicoUsd: bigint;
    usedCostPicoUsd: bigint;
    maxRuntimeMs: number;
  } | null;
}) => ({
  id: r.id,
  workspaceId: r.workspaceId,
  organizationId: r.organizationId,
  projectId: r.projectId,
  conversationId: r.conversationId,
  createdById: r.createdById,
  taskPrompt: r.taskPrompt,
  status: r.status,
  providerSlug: r.providerSlug,
  modelId: r.modelId,
  currentStep: r.currentStep,
  finalResponse: r.finalResponse,
  errorCode: r.errorCode,
  errorMessage: r.errorMessage,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  ...(r.budget
    ? {
        budget: {
          maxSteps: r.budget.maxSteps,
          usedSteps: r.budget.usedSteps,
          maxToolCalls: r.budget.maxToolCalls,
          usedToolCalls: r.budget.usedToolCalls,
          maxModelCalls: r.budget.maxModelCalls,
          usedModelCalls: r.budget.usedModelCalls,
          maxInputTokens: r.budget.maxInputTokens,
          usedInputTokens: r.budget.usedInputTokens,
          maxOutputTokens: r.budget.maxOutputTokens,
          usedOutputTokens: r.budget.usedOutputTokens,
          maxCostPicoUsd: r.budget.maxCostPicoUsd.toString(),
          usedCostPicoUsd: r.budget.usedCostPicoUsd.toString(),
          maxRuntimeMs: r.budget.maxRuntimeMs,
        },
      }
    : {}),
});

export const createAgentsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly agentPlatform: AgentPlatformService;
  readonly retrievalService: HybridRetrievalService;
}): Router => {
  const { prisma, authenticate, agentPlatform, retrievalService } = params;
  const router = Router();

  router.use(authenticate);

  const listRunsHandler: RequestHandler = async (req, res) => {
    const rawWs =
      (req.params.workspaceId as string | undefined) ??
      (typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined);
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "agent:read");

    const runs = await prisma.agentRun.findMany({
      where: { workspaceId: access.workspaceId },
      include: { budget: true },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    res.status(200).json({ runs: runs.map(serializeRun) });
  };

  router.get("/workspaces/:workspaceId/agents/runs", listRunsHandler);
  router.get("/agents/runs", listRunsHandler);

  const getMetricsHandler: RequestHandler = async (req, res) => {
    const rawWs =
      (req.params.workspaceId as string | undefined) ??
      (typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined);
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "agent:read");

    const [runs, toolExecs, approvals, mcpServers, securityDenials] = await Promise.all([
      prisma.agentRun.findMany({ where: { workspaceId: access.workspaceId }, include: { budget: true } }),
      prisma.toolExecution.findMany({ where: { workspaceId: access.workspaceId } }),
      prisma.toolApproval.findMany({ where: { workspaceId: access.workspaceId } }),
      prisma.mcpServer.findMany({ where: { workspaceId: access.workspaceId } }),
      prisma.auditLog.count({
        where: {
          workspaceId: access.workspaceId,
          action: { in: ["approval.integrity_mismatch", "tool.policy_denied"] },
        },
      }),
    ]);

    const succeededRuns = runs.filter((r) => r.status === "COMPLETED").length;
    const failedRuns = runs.filter((r) => r.status === "FAILED" || r.status === "TIMED_OUT").length;
    const cancelledRuns = runs.filter((r) => r.status === "CANCELLED").length;
    const budgetExhausted = runs.filter((r) => r.status === "BUDGET_EXCEEDED").length;
    const succeededTools = toolExecs.filter((t) => t.status === "SUCCEEDED").length;
    const failedTools = toolExecs.filter((t) => t.status === "FAILED").length;
    const timedOutTools = toolExecs.filter((t) => t.status === "TIMED_OUT").length;
    const rejectedApprovals = approvals.filter((a) => a.status === "REJECTED").length;
    const avgToolLatencyMs =
      toolExecs.filter((t) => typeof t.durationMs === "number").reduce((acc, t) => acc + (t.durationMs ?? 0), 0) /
      Math.max(1, toolExecs.filter((t) => typeof t.durationMs === "number").length);

    res.status(200).json({
      metrics: {
        agents: {
          totalRuns: runs.length,
          successfulRuns: succeededRuns,
          failedRuns,
          cancelledRuns,
          budgetExhaustionCount: budgetExhausted,
          averageModelCalls:
            runs.reduce((acc, r) => acc + (r.budget?.usedModelCalls ?? 0), 0) / Math.max(1, runs.length),
          averageToolCalls:
            runs.reduce((acc, r) => acc + (r.budget?.usedToolCalls ?? 0), 0) / Math.max(1, runs.length),
        },
        tools: {
          executionCount: toolExecs.length,
          succeededCount: succeededTools,
          failedCount: failedTools,
          timeoutCount: timedOutTools,
          averageLatencyMs: Math.round(avgToolLatencyMs),
          approvalRejectionRate: approvals.length > 0 ? rejectedApprovals / approvals.length : 0,
        },
        mcp: {
          totalServers: mcpServers.length,
          connectedServers: mcpServers.filter((s) => s.status === "CONNECTED").length,
          errorServers: mcpServers.filter((s) => s.status === "ERROR").length,
        },
        security: {
          integrityOrPolicyRejections: securityDenials,
          expiredApprovals: approvals.filter((a) => a.status === "EXPIRED").length,
        },
      },
    });
  };

  router.get("/workspaces/:workspaceId/agents/metrics", getMetricsHandler);
  router.get("/agents/metrics", getMetricsHandler);

  const createRunHandler: RequestHandler = async (req, res) => {
    const input = createRunSchema.parse(req.body);
    const rawWs = (req.params.workspaceId as string | undefined) ?? input.workspaceId;
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "agent:run");

    const idempotencyKey =
      input.idempotencyKey ??
      (typeof req.headers["idempotency-key"] === "string" && req.headers["idempotency-key"].trim()
        ? req.headers["idempotency-key"].trim()
        : randomUUID());

    const existing = await prisma.agentRun.findUnique({
      where: { workspaceId_idempotencyKey: { workspaceId: access.workspaceId, idempotencyKey } },
      include: { budget: true },
    });
    if (existing) {
      res.status(200).json({ run: serializeRun(existing), deduplicated: true });
      return;
    }

    const budgetCfg = agentPlatform.getDefaultBudget({
      ...(input.budgets?.maxSteps !== undefined ? { maxSteps: input.budgets.maxSteps } : {}),
      ...(input.budgets?.maxToolCalls !== undefined ? { maxToolCalls: input.budgets.maxToolCalls } : {}),
      ...(input.budgets?.maxRuntimeMs !== undefined ? { maxRuntimeMs: input.budgets.maxRuntimeMs } : {}),
      ...(input.budgets?.maxInputTokens !== undefined ? { maxInputTokens: input.budgets.maxInputTokens } : {}),
      ...(input.budgets?.maxOutputTokens !== undefined ? { maxOutputTokens: input.budgets.maxOutputTokens } : {}),
      ...(input.budgets?.maxCostPicoUsd !== undefined ? { maxCostPicoUsd: BigInt(input.budgets.maxCostPicoUsd) } : {}),
    });

    const activeCount = await prisma.agentRun.count({
      where: {
        workspaceId: access.workspaceId,
        status: { in: ["CREATED", "PLANNING", "RUNNING", "WAITING_FOR_APPROVAL", "WAITING_FOR_TOOL"] },
      },
    });
    if (activeCount >= budgetCfg.maxConcurrentRuns) {
      throw appError(
        "RATE_LIMITED",
        `Workspace reached maximum active concurrent agent runs (${budgetCfg.maxConcurrentRuns}).`,
        429,
      );
    }

    let systemContextParts: string[] = [];
    if (input.projectId) {
      const projAccess = await resolveProjectAccess(prisma, req.principal!.userId, input.projectId);
      if (projAccess.project.workspaceId !== access.workspaceId) {
        throw appError("FORBIDDEN", "Project does not belong to this workspace.", 403);
      }
      if (projAccess.project.instructions) {
        systemContextParts.push(`Project Instructions (${projAccess.project.name}):\n${projAccess.project.instructions}`);
      }
      const kb = await retrievalService.searchWorkspaceKnowledge({
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        projectId: input.projectId,
        query: input.taskPrompt,
        limit: 4,
      });
      if (kb.citations.length > 0) {
        systemContextParts.push(
          wrapUntrustedKnowledge(
            kb.citations.map((c) => `[${c.filename} c#${c.chunkIndex + 1}] ${c.content}`).join("\n---\n"),
          ),
        );
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      const run = await tx.agentRun.create({
        data: {
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          createdById: req.principal!.userId,
          idempotencyKey,
          taskPrompt: input.taskPrompt,
          status: "CREATED",
          stateSnapshotJson: {
            messages: [{ role: "user", content: [{ type: "text", text: input.taskPrompt }] }],
            pendingCalls: [],
            recentCallFingerprints: [],
            ...(systemContextParts.length > 0 ? { systemContext: systemContextParts.join("\n\n") } : {}),
          },
        },
      });

      await tx.agentExecutionBudget.create({
        data: {
          runId: run.id,
          maxSteps: budgetCfg.maxSteps,
          maxToolCalls: budgetCfg.maxToolCalls,
          maxModelCalls: budgetCfg.maxModelCalls,
          maxRuntimeMs: budgetCfg.maxRuntimeMs,
          maxToolRuntimeMs: budgetCfg.maxToolRuntimeMs,
          maxInputTokens: budgetCfg.maxInputTokens,
          maxOutputTokens: budgetCfg.maxOutputTokens,
          maxCostPicoUsd: budgetCfg.maxCostPicoUsd,
          maxToolOutputBytes: budgetCfg.maxToolOutputBytes,
          maxContextTokens: budgetCfg.maxContextTokens,
          maxConcurrentRuns: budgetCfg.maxConcurrentRuns,
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          actorUserId: req.principal!.userId,
          action: "agent.run_started",
          resourceType: "agent_run",
          resourceId: run.id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { projectId: input.projectId ?? null },
        },
      });

      return tx.agentRun.findUniqueOrThrow({ where: { id: run.id }, include: { budget: true } });
    });

    await agentPlatform.dispatchAgentExecution({
      runId: created.id,
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
      userId: req.principal!.userId,
      projectId: input.projectId ?? null,
      rbacPermissions: access.permissions,
      routingInput: {
        mode: input.provider ? "manual" : input.mode,
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        ...(input.credentialId ? { credentialId: input.credentialId } : {}),
      },
      correlationId: req.correlationId,
    });

    res.status(202).json({ run: serializeRun(created), deduplicated: false });
  };

  router.post("/workspaces/:workspaceId/agents/runs", createRunHandler);
  router.post("/agents/runs", createRunHandler);

  router.get("/agents/runs/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    await agentPlatform.persistence.expireStaleApprovals();

    const run = await prisma.agentRun.findUnique({
      where: { id },
      include: {
        budget: true,
        steps: { orderBy: { stepIndex: "asc" } },
        toolExecutions: { orderBy: { createdAt: "asc" } },
        approvals: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:read");

    res.status(200).json({
      run: serializeRun(run),
      steps: run.steps,
      toolExecutions: run.toolExecutions,
      approvals: run.approvals,
    });
  });

  router.post("/agents/runs/:id/cancel", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const run = await prisma.agentRun.findUnique({ where: { id } });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:run");

    const abortedInMemory = await agentPlatform.cancelRun(id);
    if (["CREATED", "PLANNING", "RUNNING", "WAITING_FOR_APPROVAL", "WAITING_FOR_TOOL"].includes(run.status)) {
      await prisma.$transaction([
        prisma.toolApproval.updateMany({
          where: { agentRunId: id, status: "PENDING" },
          data: { status: "CANCELLED", decidedAt: new Date() },
        }),
        prisma.toolExecution.updateMany({
          where: { agentRunId: id, status: { in: ["REQUESTED", "VALIDATING", "AWAITING_APPROVAL", "AUTHORIZED", "QUEUED", "RUNNING"] } },
          data: { status: "CANCELLED", errorCode: "CANCELLED", errorMessage: "Cancelled by user", completedAt: new Date() },
        }),
        prisma.agentRun.update({
          where: { id },
          data: { status: "CANCELLED", errorCode: "CANCELLED", errorMessage: "Cancelled by user", completedAt: new Date() },
        }),
      ]);
      const ev = await agentPlatform.persistence.appendEvent(id, "run.failed", {
        runId: id,
        status: "CANCELLED",
        errorCode: "CANCELLED",
        errorMessage: "Cancelled by user.",
      });
      await agentPlatform.eventBroker.publish(id, ev);
    }

    res.status(200).json({ cancelled: true, abortedInMemory });
  });

  router.post("/agents/runs/:id/resume", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const run = await prisma.agentRun.findUnique({ where: { id } });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:run");

    if (run.status !== "WAITING_FOR_APPROVAL") {
      throw appError("CONFLICT", `Run in status '${run.status}' cannot be resumed.`, 409);
    }

    await agentPlatform.dispatchAgentExecution({
      runId: run.id,
      workspaceId: run.workspaceId,
      organizationId: run.organizationId,
      userId: req.principal!.userId,
      projectId: run.projectId,
      rbacPermissions: access.permissions,
      routingInput: {
        mode: run.providerSlug ? "manual" : "auto",
        ...(run.providerSlug ? { provider: run.providerSlug as "openai" } : {}),
        ...(run.modelId ? { modelId: run.modelId } : {}),
      },
      correlationId: req.correlationId,
    });

    res.status(202).json({ resumed: true, runId: run.id });
  });

  router.get("/agents/runs/:id/events", async (req, res: Response) => {
    const { id } = uuidParamSchema.parse(req.params);
    const run = await prisma.agentRun.findUnique({ where: { id } });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:read");

    const rawLastId = req.headers["last-event-id"] ?? req.query.lastEventId;
    const afterSeq = typeof rawLastId === "string" && /^\d+$/.test(rawLastId) ? Number(rawLastId) : 0;

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const replay = await prisma.agentRunEvent.findMany({
      where: { runId: id, sequence: { gt: afterSeq } },
      orderBy: { sequence: "asc" },
    });

    let lastSentSeq = afterSeq;
    for (const ev of replay) {
      res.write(formatSseEvent(ev.sequence, ev.eventType, (ev.payloadJson ?? {}) as Record<string, unknown>));
      lastSentSeq = ev.sequence;
    }

    const latestRun = await prisma.agentRun.findUnique({ where: { id }, select: { status: true } });
    if (
      latestRun &&
      ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"].includes(latestRun.status)
    ) {
      res.end();
      return;
    }

    const unsubscribe = agentPlatform.eventBroker.subscribe(
      id,
      (ev) => {
        if (ev.sequence <= lastSentSeq) return;
        lastSentSeq = ev.sequence;
        res.write(formatSseEvent(ev.sequence, ev.eventType, (ev.payloadJson ?? {}) as Record<string, unknown>));
      },
      () => {
        unsubscribe();
        if (!res.writableEnded) res.end();
      },
    );

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": keep-alive\n\n");
    }, 15_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  return router;
};
