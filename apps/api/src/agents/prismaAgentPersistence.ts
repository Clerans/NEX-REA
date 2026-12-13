import type {
  AgentBudgetConfig,
  AgentBudgetUsageState,
  AgentPersistencePort,
  AgentRunStateSnapshot,
  AgentRunStatus,
  PersistedAgentRun,
  PersistedApprovalRecord,
  PersistedToolExecutionRecord,
} from "@nexvision/agents";
import type { ToolExecutionStatus } from "@nexvision/tools";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";

export class PrismaAgentPersistence implements AgentPersistencePort {
  constructor(private readonly prisma: PrismaClient) {}

  public async getRun(runId: string): Promise<PersistedAgentRun | null> {
    const row = await this.prisma.agentRun.findUnique({ where: { id: runId } });
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      organizationId: row.organizationId,
      projectId: row.projectId,
      conversationId: row.conversationId,
      createdById: row.createdById,
      idempotencyKey: row.idempotencyKey,
      taskPrompt: row.taskPrompt,
      status: row.status as AgentRunStatus,
      providerSlug: row.providerSlug,
      modelId: row.modelId,
      currentStep: row.currentStep,
      finalResponse: row.finalResponse,
      stateSnapshotJson: row.stateSnapshotJson as AgentRunStateSnapshot | null,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
    };
  }

  public async getBudget(runId: string): Promise<{
    readonly config: AgentBudgetConfig;
    readonly usage: AgentBudgetUsageState;
  } | null> {
    const [budget, run] = await Promise.all([
      this.prisma.agentExecutionBudget.findUnique({ where: { runId } }),
      this.prisma.agentRun.findUnique({ where: { id: runId }, select: { startedAt: true, createdAt: true } }),
    ]);
    if (!budget || !run) return null;
    return {
      config: {
        maxSteps: budget.maxSteps,
        maxToolCalls: budget.maxToolCalls,
        maxModelCalls: budget.maxModelCalls,
        maxRuntimeMs: budget.maxRuntimeMs,
        maxToolRuntimeMs: budget.maxToolRuntimeMs,
        maxInputTokens: budget.maxInputTokens,
        maxOutputTokens: budget.maxOutputTokens,
        maxCostPicoUsd: budget.maxCostPicoUsd,
        maxToolOutputBytes: budget.maxToolOutputBytes,
        maxContextTokens: budget.maxContextTokens,
        maxConcurrentRuns: budget.maxConcurrentRuns,
      },
      usage: {
        usedSteps: budget.usedSteps,
        usedToolCalls: budget.usedToolCalls,
        usedModelCalls: budget.usedModelCalls,
        usedInputTokens: budget.usedInputTokens,
        usedOutputTokens: budget.usedOutputTokens,
        usedCostPicoUsd: budget.usedCostPicoUsd,
        startedAtMs: (run.startedAt ?? run.createdAt).getTime(),
      },
    };
  }

  public async updateRun(
    runId: string,
    patch: {
      readonly status?: AgentRunStatus;
      readonly providerSlug?: string | null;
      readonly modelId?: string | null;
      readonly currentStep?: number;
      readonly finalResponse?: string | null;
      readonly stateSnapshotJson?: AgentRunStateSnapshot | null;
      readonly errorCode?: string | null;
      readonly errorMessage?: string | null;
      readonly startedAt?: Date;
      readonly completedAt?: Date;
    },
  ): Promise<void> {
    await this.prisma.agentRun.update({
      where: { id: runId },
      data: {
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.providerSlug !== undefined ? { providerSlug: patch.providerSlug } : {}),
        ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
        ...(patch.currentStep !== undefined ? { currentStep: patch.currentStep } : {}),
        ...(patch.finalResponse !== undefined ? { finalResponse: patch.finalResponse } : {}),
        ...(patch.stateSnapshotJson !== undefined
          ? {
              stateSnapshotJson:
                patch.stateSnapshotJson === null
                  ? Prisma.JsonNull
                  : (patch.stateSnapshotJson as unknown as Prisma.InputJsonValue),
            }
          : {}),
        ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
        ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
        ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
        ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
      },
    });
  }

  public async updateBudgetUsage(runId: string, usage: AgentBudgetUsageState): Promise<void> {
    await this.prisma.agentExecutionBudget.update({
      where: { runId },
      data: {
        usedSteps: usage.usedSteps,
        usedToolCalls: usage.usedToolCalls,
        usedModelCalls: usage.usedModelCalls,
        usedInputTokens: usage.usedInputTokens,
        usedOutputTokens: usage.usedOutputTokens,
        usedCostPicoUsd: usage.usedCostPicoUsd,
      },
    });
  }

  public async appendStep(step: {
    readonly runId: string;
    readonly stepIndex: number;
    readonly stepType: string;
    readonly status: string;
    readonly modelCallsUsed: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly toolExecutionId?: string;
    readonly approvalId?: string;
    readonly payloadJson: unknown;
    readonly durationMs: number;
  }): Promise<void> {
    await this.prisma.agentStep.create({
      data: {
        runId: step.runId,
        stepIndex: step.stepIndex,
        stepType: step.stepType,
        status: step.status,
        modelCallsUsed: step.modelCallsUsed,
        inputTokens: step.inputTokens,
        outputTokens: step.outputTokens,
        ...(step.toolExecutionId ? { toolExecutionId: step.toolExecutionId } : {}),
        ...(step.approvalId ? { approvalId: step.approvalId } : {}),
        payloadJson: (step.payloadJson ?? {}) as Prisma.InputJsonValue,
        durationMs: step.durationMs,
      },
    });
  }

  public async appendEvent(
    runId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<{
    readonly id: string;
    readonly sequence: number;
    readonly eventType: string;
    readonly payloadJson: unknown;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const last = await tx.agentRunEvent.findFirst({
        where: { runId },
        orderBy: { sequence: "desc" },
        select: { sequence: true },
      });
      const nextSeq = (last?.sequence ?? 0) + 1;
      const created = await tx.agentRunEvent.create({
        data: {
          runId,
          sequence: nextSeq,
          eventType,
          payloadJson: payload as Prisma.InputJsonValue,
        },
      });
      return {
        id: created.id,
        sequence: created.sequence,
        eventType: created.eventType,
        payloadJson: created.payloadJson,
      };
    });
  }

  public async findOrCreateToolExecution(params: {
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly projectId: string | null;
    readonly agentRunId: string;
    readonly conversationId: string | null;
    readonly requestedById: string;
    readonly toolId: string;
    readonly mcpServerId: string | null;
    readonly idempotencyKey: string;
    readonly inputJson: unknown;
  }): Promise<{ readonly record: PersistedToolExecutionRecord; readonly existed: boolean }> {
    const existing = await this.prisma.toolExecution.findUnique({
      where: {
        workspaceId_idempotencyKey: {
          workspaceId: params.workspaceId,
          idempotencyKey: params.idempotencyKey,
        },
      },
    });
    if (existing) {
      return {
        record: {
          id: existing.id,
          status: existing.status as ToolExecutionStatus,
          approvalId: existing.approvalId,
          outputJson: existing.outputJson,
          errorMessage: existing.errorMessage,
        },
        existed: true,
      };
    }

    const created = await this.prisma.toolExecution.create({
      data: {
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        projectId: params.projectId,
        agentRunId: params.agentRunId,
        conversationId: params.conversationId,
        requestedById: params.requestedById,
        toolKey: params.toolId,
        mcpServerId: params.mcpServerId,
        idempotencyKey: params.idempotencyKey,
        status: "REQUESTED",
        inputJson: (params.inputJson ?? {}) as Prisma.InputJsonValue,
        startedAt: new Date(),
      },
    });

    await this.prisma.toolExecutionEvent.create({
      data: {
        executionId: created.id,
        status: "REQUESTED",
        payloadJson: { toolKey: params.toolId },
      },
    });

    return {
      record: {
        id: created.id,
        status: created.status as ToolExecutionStatus,
        approvalId: created.approvalId,
        outputJson: created.outputJson,
        errorMessage: created.errorMessage,
      },
      existed: false,
    };
  }

  public async updateToolExecution(
    executionId: string,
    patch: {
      readonly status: ToolExecutionStatus;
      readonly approvalId?: string | null;
      readonly outputJson?: unknown;
      readonly errorCode?: string | null;
      readonly errorMessage?: string | null;
      readonly durationMs?: number;
      readonly startedAt?: Date;
      readonly completedAt?: Date;
    },
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.toolExecution.update({
        where: { id: executionId },
        data: {
          status: patch.status,
          ...(patch.approvalId !== undefined ? { approvalId: patch.approvalId } : {}),
          ...(patch.outputJson !== undefined
            ? { outputJson: patch.outputJson as Prisma.InputJsonValue }
            : {}),
          ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
          ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
          ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
          ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
          ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
        },
      }),
      this.prisma.toolExecutionEvent.create({
        data: {
          executionId,
          status: patch.status,
          payloadJson: {
            ...(patch.errorCode ? { errorCode: patch.errorCode } : {}),
            ...(patch.errorMessage ? { errorMessage: patch.errorMessage } : {}),
          },
        },
      }),
    ]);
  }

  public async createApprovalRequest(params: {
    readonly workspaceId: string;
    readonly agentRunId: string;
    readonly toolExecutionId: string;
    readonly requestedById: string;
    readonly toolId: string;
    readonly toolName: string;
    readonly mcpServerId: string | null;
    readonly riskLevel: string;
    readonly argumentsJson: unknown;
    readonly actionSummary: string;
    readonly expectedImpact: string;
    readonly requestHash: string;
    readonly policyVersion: number;
    readonly expiresAt: Date;
  }): Promise<PersistedApprovalRecord> {
    const created = await this.prisma.toolApproval.create({
      data: {
        workspaceId: params.workspaceId,
        agentRunId: params.agentRunId,
        toolExecutionId: params.toolExecutionId,
        requestedById: params.requestedById,
        toolKey: params.toolId,
        toolName: params.toolName,
        mcpServerId: params.mcpServerId,
        riskLevel: params.riskLevel as "LOW" | "MEDIUM" | "HIGH" | "CRITICAL",
        argumentsJson: (params.argumentsJson ?? {}) as Prisma.InputJsonValue,
        actionSummary: params.actionSummary,
        expectedImpact: params.expectedImpact,
        requestHash: params.requestHash,
        policyVersion: params.policyVersion,
        status: "PENDING",
        expiresAt: params.expiresAt,
      },
    });
    return {
      id: created.id,
      status: created.status,
      requestHash: created.requestHash,
      policyVersion: created.policyVersion,
      expiresAt: created.expiresAt,
    };
  }

  public async getApproval(approvalId: string): Promise<PersistedApprovalRecord | null> {
    const row = await this.prisma.toolApproval.findUnique({ where: { id: approvalId } });
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      requestHash: row.requestHash,
      policyVersion: row.policyVersion,
      expiresAt: row.expiresAt,
    };
  }

  /** Expires overdue pending approvals and their bound tool executions cleanly. */
  public async expireStaleApprovals(workspaceId?: string): Promise<number> {
    const now = new Date();
    const stale = await this.prisma.toolApproval.findMany({
      where: {
        ...(workspaceId ? { workspaceId } : {}),
        status: "PENDING",
        expiresAt: { lte: now },
      },
      select: { id: true, toolExecutionId: true },
    });
    if (stale.length === 0) return 0;

    await this.prisma.$transaction([
      this.prisma.toolApproval.updateMany({
        where: { id: { in: stale.map((s) => s.id) }, status: "PENDING" },
        data: { status: "EXPIRED", decidedAt: now },
      }),
      this.prisma.toolExecution.updateMany({
        where: {
          id: { in: stale.map((s) => s.toolExecutionId) },
          status: "AWAITING_APPROVAL",
        },
        data: {
          status: "EXPIRED",
          errorCode: "APPROVAL_EXPIRED",
          errorMessage: "Approval request expired before decision.",
          completedAt: now,
        },
      }),
    ]);
    return stale.length;
  }

  /**
   * Recovery guard executed on worker/API boot:
   * Safely closes interrupted RUNNING/WAITING_FOR_TOOL runs and prevents
   * non-idempotent external side-effecting tool calls from replaying silently.
   */
  public async recoverInterruptedRuns(): Promise<number> {
    const now = new Date();
    const orphanedRuns = await this.prisma.agentRun.findMany({
      where: { status: { in: ["RUNNING", "WAITING_FOR_TOOL"] } },
      select: { id: true },
    });
    if (orphanedRuns.length === 0) return 0;

    const runIds = orphanedRuns.map((r) => r.id);
    await this.prisma.$transaction([
      this.prisma.toolExecution.updateMany({
        where: { agentRunId: { in: runIds }, status: { in: ["REQUESTED", "VALIDATING", "AUTHORIZED", "QUEUED", "RUNNING"] } },
        data: {
          status: "FAILED",
          errorCode: "WORKER_INTERRUPTED_NO_REPLAY",
          errorMessage: "Execution interrupted by worker restart; side-effecting call not replayed automatically.",
          completedAt: now,
        },
      }),
      this.prisma.agentRun.updateMany({
        where: { id: { in: runIds } },
        data: {
          status: "FAILED",
          errorCode: "WORKER_INTERRUPTED",
          errorMessage: "Agent worker restarted while execution was in flight. Review steps and retry safely.",
          completedAt: now,
        },
      }),
    ]);
    return runIds.length;
  }
}
