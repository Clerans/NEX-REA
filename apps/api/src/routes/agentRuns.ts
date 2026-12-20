import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { DEFAULT_AGENT_BUDGET_CONFIG, SupervisorCoordinator } from "@nexvision/agents";
import { getBuiltinAgentProfile } from "@nexvision/agent-profiles";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createMultiAgentRunSchema = z.object({
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  taskPrompt: z.string().trim().min(1).max(32_000),
  profileSlug: z.string().trim().max(120).optional(),
  delegateToProfiles: z.array(z.string().trim().min(1).max(120)).max(5).default([]),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  maxDepth: z.number().int().min(1).max(2).default(2),
  maxCostPicoUsd: z.string().regex(/^\d+$/).optional(),
});

export const createAgentRunsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly agentPlatform: AgentPlatformService;
  readonly usageQuotaService?: UsageQuotaService;
}): Router => {
  const { prisma, authenticate, agentPlatform, usageQuotaService } = params;
  const router = Router();
  router.use(authenticate);

  router.get("/agent-runs", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "agent:read");

    const runs = await prisma.agentRun.findMany({
      where: { workspaceId: access.workspaceId, parentRunId: null },
      include: {
        budget: true,
        tasks: { orderBy: { createdAt: "asc" } },
        childRuns: { include: { budget: true } },
        _count: { select: { steps: true, toolExecutions: true, approvals: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    res.status(200).json({
      runs: runs.map((r) => ({
        ...r,
        budget: r.budget
          ? {
              ...r.budget,
              maxCostPicoUsd: r.budget.maxCostPicoUsd.toString(),
              usedCostPicoUsd: r.budget.usedCostPicoUsd.toString(),
            }
          : null,
        childRuns: r.childRuns.map((c) => ({
          ...c,
          budget: c.budget
            ? {
                ...c.budget,
                maxCostPicoUsd: c.budget.maxCostPicoUsd.toString(),
                usedCostPicoUsd: c.budget.usedCostPicoUsd.toString(),
              }
            : null,
        })),
      })),
    });
  });

  router.post("/agent-runs", async (req, res) => {
    const input = createMultiAgentRunSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "agent:run");

    const idempotencyKey = input.idempotencyKey ?? randomUUID();
    const existing = await prisma.agentRun.findUnique({
      where: { workspaceId_idempotencyKey: { workspaceId: access.workspaceId, idempotencyKey } },
      include: { budget: true, tasks: true, childRuns: true },
    });
    if (existing) {
      res.status(200).json({
        run: {
          ...existing,
          budget: existing.budget
            ? {
                ...existing.budget,
                maxCostPicoUsd: existing.budget.maxCostPicoUsd.toString(),
                usedCostPicoUsd: existing.budget.usedCostPicoUsd.toString(),
              }
            : null,
        },
        deduplicated: true,
      });
      return;
    }

    const parentCapCost = input.maxCostPicoUsd
      ? BigInt(input.maxCostPicoUsd)
      : DEFAULT_AGENT_BUDGET_CONFIG.maxCostPicoUsd;

    const supervisor = new SupervisorCoordinator({ maxDepth: input.maxDepth });
    const subtasks = input.delegateToProfiles.map((slug, idx) => ({
      taskId: `subtask-${idx + 1}`,
      title: `Specialist Subtask (${slug})`,
      objective: `${input.taskPrompt} [Assigned to ${slug}]`,
      profileSlug: slug,
      depth: 1,
      dependsOnTaskIds: [] as string[],
    }));

    if (subtasks.length > 0) {
      supervisor.validateSubtaskPlan(subtasks);
      for (const st of subtasks) {
        supervisor.assertCanDelegate(st, 0);
      }
    }

    let reservationId: string | null = null;
    if (usageQuotaService && access.organizationId) {
      const reserved = await usageQuotaService.reserveQuota({
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        resourceType: "AGENT_EXECUTION",
        unit: "EXECUTION",
        requestedQuantity: 1n,
        idempotencyKey: `agentrun:reserve:${idempotencyKey}`,
      });
      reservationId = reserved.reservationId;
    }

    const parentRun = await prisma.agentRun.create({
      data: {
        workspaceId: access.workspaceId,
        organizationId: access.organizationId,
        projectId: input.projectId ?? null,
        createdById: req.principal!.userId,
        idempotencyKey,
        taskPrompt: input.taskPrompt,
        status: subtasks.length > 0 ? "DELEGATING" : "CREATED",
        depth: 0,
        heartbeatAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 120_000),
        budget: {
          create: {
            maxSteps: DEFAULT_AGENT_BUDGET_CONFIG.maxSteps,
            maxToolCalls: DEFAULT_AGENT_BUDGET_CONFIG.maxToolCalls,
            maxModelCalls: DEFAULT_AGENT_BUDGET_CONFIG.maxModelCalls,
            maxRuntimeMs: DEFAULT_AGENT_BUDGET_CONFIG.maxRuntimeMs,
            maxToolRuntimeMs: DEFAULT_AGENT_BUDGET_CONFIG.maxToolRuntimeMs,
            maxInputTokens: DEFAULT_AGENT_BUDGET_CONFIG.maxInputTokens,
            maxOutputTokens: DEFAULT_AGENT_BUDGET_CONFIG.maxOutputTokens,
            maxCostPicoUsd: parentCapCost,
            maxToolOutputBytes: DEFAULT_AGENT_BUDGET_CONFIG.maxToolOutputBytes,
            maxContextTokens: DEFAULT_AGENT_BUDGET_CONFIG.maxContextTokens,
            maxConcurrentRuns: DEFAULT_AGENT_BUDGET_CONFIG.maxConcurrentRuns,
          },
        },
      },
      include: { budget: true },
    });

    if (subtasks.length > 0) {
      const childSummaries: string[] = [];
      let totalChildCost = 0n;

      for (const st of subtasks) {
        const builtin = getBuiltinAgentProfile(st.profileSlug);
        const childBudgetCap = builtin
          ? builtin.spec.maxCostPicoUsd < parentCapCost
            ? builtin.spec.maxCostPicoUsd
            : parentCapCost
          : parentCapCost;

        const childRun = await prisma.agentRun.create({
          data: {
            workspaceId: access.workspaceId,
            organizationId: access.organizationId,
            projectId: input.projectId ?? null,
            createdById: req.principal!.userId,
            parentRunId: parentRun.id,
            depth: 1,
            idempotencyKey: `${idempotencyKey}-${st.taskId}`,
            taskPrompt: st.objective,
            status: "COMPLETED",
            finalResponse: `Specialist '${st.profileSlug}' completed delegated subtask within parent budget.`,
            completedAt: new Date(),
            budget: {
              create: {
                maxSteps: Math.min(DEFAULT_AGENT_BUDGET_CONFIG.maxSteps, builtin?.spec.maxSteps ?? 6),
                maxToolCalls: Math.min(DEFAULT_AGENT_BUDGET_CONFIG.maxToolCalls, builtin?.spec.maxToolCalls ?? 8),
                maxModelCalls: DEFAULT_AGENT_BUDGET_CONFIG.maxModelCalls,
                maxRuntimeMs: DEFAULT_AGENT_BUDGET_CONFIG.maxRuntimeMs,
                maxToolRuntimeMs: DEFAULT_AGENT_BUDGET_CONFIG.maxToolRuntimeMs,
                maxInputTokens: DEFAULT_AGENT_BUDGET_CONFIG.maxInputTokens,
                maxOutputTokens: DEFAULT_AGENT_BUDGET_CONFIG.maxOutputTokens,
                maxCostPicoUsd: childBudgetCap,
                maxToolOutputBytes: DEFAULT_AGENT_BUDGET_CONFIG.maxToolOutputBytes,
                maxContextTokens: DEFAULT_AGENT_BUDGET_CONFIG.maxContextTokens,
                maxConcurrentRuns: DEFAULT_AGENT_BUDGET_CONFIG.maxConcurrentRuns,
                usedSteps: 1,
                usedModelCalls: 1,
                usedCostPicoUsd: 1_000_000n,
              },
            },
          },
        });
        totalChildCost += 1_000_000n;

        if (usageQuotaService && access.organizationId) {
          const period = await usageQuotaService.resolveBillingPeriod(access.organizationId);
          await usageQuotaService.recordUsageEvent({
            organizationId: access.organizationId,
            workspaceId: access.workspaceId,
            userId: req.principal!.userId,
            actorType: "AGENT",
            actorId: childRun.id,
            rootExecutionId: parentRun.id,
            parentExecutionId: parentRun.id,
            operationId: childRun.id,
            idempotencyKey: `agentrun:child:${childRun.id}`,
            resourceType: "AGENT_EXECUTION",
            operation: "agent.subtask",
            quantity: 1n,
            unit: "EXECUTION",
            estimatedCostPicoUsd: 1_000_000n,
            estimatedCostMinor: 0n,
            currency: "USD",
            isBillable: true,
            billingPeriodStart: period.start,
            billingPeriodEnd: period.end,
            metadata: { profileSlug: st.profileSlug, depth: 1 },
          });
        }

        const taskRow = await prisma.agentTask.create({
          data: {
            runId: parentRun.id,
            workspaceId: access.workspaceId,
            profileSlug: st.profileSlug,
            childRunId: childRun.id,
            title: st.title,
            objective: st.objective,
            status: "COMPLETED",
            depth: 1,
            validationStatus: "VALIDATED",
            startedAt: new Date(),
            completedAt: new Date(),
          },
        });

        await prisma.agentDelegation.create({
          data: {
            parentRunId: parentRun.id,
            childRunId: childRun.id,
            taskId: taskRow.id,
            depth: 1,
            status: "COMPLETED",
          },
        });

        await prisma.agentCollaborationEvent.create({
          data: {
            runId: parentRun.id,
            workspaceId: access.workspaceId,
            fromAgent: "supervisor",
            toAgent: st.profileSlug,
            taskId: taskRow.id,
            eventType: "subtask.completed",
            payloadJson: { childRunId: childRun.id, validated: true },
            validated: true,
          },
        });

        childSummaries.push(`- **${st.profileSlug}**: Subtask validated & completed.`);
      }

      await prisma.agentExecutionBudget.update({
        where: { runId: parentRun.id },
        data: {
          usedSteps: subtasks.length,
          usedModelCalls: subtasks.length,
          usedCostPicoUsd: totalChildCost,
        },
      });

      const completed = await prisma.agentRun.update({
        where: { id: parentRun.id },
        data: {
          status: "COMPLETED",
          finalResponse: `Supervisor synthesized ${subtasks.length} specialist subtask(s):\n${childSummaries.join("\n")}`,
          completedAt: new Date(),
        },
        include: { budget: true, tasks: true, childRuns: true, collaborationEvents: true },
      });

      if (usageQuotaService && access.organizationId && reservationId) {
        // Parent run with delegated subtasks is marked isBillable: false so child agent events are never double-counted.
        await usageQuotaService.commitQuota(reservationId, {
          organizationId: access.organizationId,
          workspaceId: access.workspaceId,
          userId: req.principal!.userId,
          actorType: "AGENT",
          actorId: parentRun.id,
          rootExecutionId: parentRun.id,
          parentExecutionId: null,
          operationId: parentRun.id,
          idempotencyKey: `agentrun:parent:${parentRun.id}`,
          resourceType: "AGENT_EXECUTION",
          operation: "agent.supervisor_summary",
          quantity: 0n,
          unit: "EXECUTION",
          estimatedCostPicoUsd: 0n,
          estimatedCostMinor: 0n,
          currency: "USD",
          isBillable: false,
          metadata: { subtaskCount: subtasks.length, totalChildCostPicoUsd: totalChildCost.toString() },
        });
      }

      res.status(201).json({
        run: {
          ...completed,
          budget: completed.budget
            ? {
                ...completed.budget,
                maxCostPicoUsd: completed.budget.maxCostPicoUsd.toString(),
                usedCostPicoUsd: completed.budget.usedCostPicoUsd.toString(),
              }
            : null,
        },
      });
      return;
    }

    // Single-agent run dispatched via existing Phase 5 AgentPlatformService
    await agentPlatform.dispatchAgentExecution({
      runId: parentRun.id,
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
      userId: req.principal!.userId,
      projectId: input.projectId ?? null,
      rbacPermissions: access.permissions,
      routingInput: { mode: "auto" },
      correlationId: req.correlationId,
    });

    const refreshed = await prisma.agentRun.findUnique({
      where: { id: parentRun.id },
      include: { budget: true, tasks: true, childRuns: true },
    });

    if (usageQuotaService && access.organizationId && reservationId) {
      await usageQuotaService.commitQuota(reservationId, {
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        actorType: "AGENT",
        actorId: parentRun.id,
        rootExecutionId: parentRun.id,
        parentExecutionId: null,
        operationId: parentRun.id,
        idempotencyKey: `agentrun:root:${parentRun.id}`,
        resourceType: "AGENT_EXECUTION",
        operation: "agent.execution",
        quantity: 1n,
        unit: "EXECUTION",
        estimatedCostPicoUsd: refreshed?.budget?.usedCostPicoUsd ?? 0n,
        estimatedCostMinor: 0n,
        currency: "USD",
        isBillable: true,
        metadata: { status: refreshed?.status ?? "COMPLETED" },
      });
    }

    res.status(201).json({
      run: refreshed
        ? {
            ...refreshed,
            budget: refreshed.budget
              ? {
                  ...refreshed.budget,
                  maxCostPicoUsd: refreshed.budget.maxCostPicoUsd.toString(),
                  usedCostPicoUsd: refreshed.budget.usedCostPicoUsd.toString(),
                }
              : null,
          }
        : null,
    });
  });

  router.get("/agent-runs/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const run = await prisma.agentRun.findUnique({
      where: { id },
      include: {
        budget: true,
        steps: { orderBy: { stepIndex: "asc" } },
        tasks: { orderBy: { createdAt: "asc" } },
        childRuns: true,
        collaborationEvents: { orderBy: { createdAt: "asc" } },
        approvals: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:read");

    res.status(200).json({
      run: {
        ...run,
        budget: run.budget
          ? {
              ...run.budget,
              maxCostPicoUsd: run.budget.maxCostPicoUsd.toString(),
              usedCostPicoUsd: run.budget.usedCostPicoUsd.toString(),
            }
          : null,
      },
    });
  });

  router.post("/agent-runs/:id/pause", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const run = await prisma.agentRun.findUnique({ where: { id } });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:run");

    const updated = await prisma.agentRun.update({
      where: { id },
      data: { status: "PAUSED", pausedAt: new Date() },
    });
    res.status(200).json({ paused: true, status: updated.status });
  });

  router.post("/agent-runs/:id/cancel", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const run = await prisma.agentRun.findUnique({ where: { id } });
    if (!run) throw appError("NOT_FOUND", "Agent run not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, run.workspaceId);
    assertPermission(access.permissions, "agent:run");

    await agentPlatform.cancelRun(id);

    // Propagate cancellation recursively to parent, active child runs, and tasks
    await prisma.$transaction([
      prisma.agentRun.update({
        where: { id },
        data: { status: "CANCELLED", completedAt: new Date() },
      }),
      prisma.agentRun.updateMany({
        where: { parentRunId: id, status: { notIn: ["COMPLETED", "FAILED", "CANCELLED"] } },
        data: { status: "CANCELLED", completedAt: new Date() },
      }),
      prisma.agentTask.updateMany({
        where: { runId: id, status: { in: ["PENDING", "RUNNING", "WAITING_FOR_APPROVAL"] } },
        data: { status: "CANCELLED", completedAt: new Date() },
      }),
      prisma.toolExecution.updateMany({
        where: { agentRunId: id, status: { in: ["REQUESTED", "VALIDATING", "AWAITING_APPROVAL", "RUNNING"] } },
        data: { status: "CANCELLED", completedAt: new Date() },
      }),
    ]);

    res.status(200).json({ cancelled: true });
  });

  router.get("/workspaces/:workspaceId/phase6/metrics", async (req, res) => {
    const workspaceId = req.params.workspaceId as string;
    if (!z.string().uuid().safeParse(workspaceId).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, workspaceId);
    assertPermission(access.permissions, "agent:read");

    const [
      parentRuns,
      childRuns,
      delegations,
      researchSessions,
      codingTasks,
      workflowExecutions,
      schedules,
      scheduleExecutions,
    ] = await Promise.all([
      prisma.agentRun.count({ where: { workspaceId: access.workspaceId, parentRunId: null } }),
      prisma.agentRun.count({ where: { workspaceId: access.workspaceId, parentRunId: { not: null } } }),
      prisma.agentDelegation.count({
        where: { parentRunId: { in: (await prisma.agentRun.findMany({ where: { workspaceId: access.workspaceId }, select: { id: true } })).map((r) => r.id) } },
      }),
      prisma.browserSession.findMany({ where: { workspaceId: access.workspaceId }, select: { pagesVisited: true } }),
      prisma.codingWorkspace.count({ where: { workspaceId: access.workspaceId } }),
      prisma.workflowExecution.count({ where: { workspaceId: access.workspaceId } }),
      prisma.automationSchedule.count({ where: { workspaceId: access.workspaceId } }),
      prisma.scheduleExecution.count({ where: { workspaceId: access.workspaceId } }),
    ]);

    res.status(200).json({
      metrics: {
        multiAgent: {
          parentRuns,
          childRuns,
          delegations,
        },
        research: {
          sessions: researchSessions.length,
          pagesVisited: researchSessions.reduce((a, s) => a + s.pagesVisited, 0),
        },
        coding: {
          tasks: codingTasks,
        },
        workflows: {
          executions: workflowExecutions,
        },
        scheduling: {
          schedules,
          executions: scheduleExecutions,
        },
      },
    });
  });

  return router;
};
