import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { verifyApprovalRequestHash } from "@nexvision/tools";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });
const decideSchema = z.object({
  reason: z.string().trim().max(400).optional(),
  autoResume: z.boolean().default(true),
  mode: z.enum(["manual", "auto"]).default("auto"),
  provider: z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]).optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
});

export const createApprovalsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly agentPlatform: AgentPlatformService;
}): Router => {
  const { prisma, authenticate, agentPlatform } = params;
  const router = Router();

  router.use(authenticate);

  const listApprovalsHandler: RequestHandler = async (req, res) => {
    const rawWs =
      (req.params.workspaceId as string | undefined) ??
      (typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined);
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "agent:read");

    await agentPlatform.persistence.expireStaleApprovals(access.workspaceId);

    const statusFilter = typeof req.query.status === "string" ? req.query.status : undefined;
    const approvals = await prisma.toolApproval.findMany({
      where: {
        workspaceId: access.workspaceId,
        ...(statusFilter ? { status: statusFilter as "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED" } : {}),
      },
      include: {
        decisions: { orderBy: { createdAt: "desc" }, take: 5 },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    res.status(200).json({ approvals });
  };

  router.get("/workspaces/:workspaceId/approvals", listApprovalsHandler);
  router.get("/approvals", listApprovalsHandler);

  router.get("/approvals/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    await agentPlatform.persistence.expireStaleApprovals();

    const approval = await prisma.toolApproval.findUnique({
      where: { id },
      include: { decisions: { orderBy: { createdAt: "desc" } } },
    });
    if (!approval) throw appError("NOT_FOUND", "Approval request not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, approval.workspaceId);
    assertPermission(access.permissions, "agent:read");

    res.status(200).json({ approval });
  });

  const decideApproval = async (params: {
    readonly id: string;
    readonly decision: "APPROVED" | "REJECTED";
    readonly userId: string;
    readonly reason?: string;
    readonly ipAddress: string;
    readonly correlationId: string;
  }) => {
    const approval = await prisma.toolApproval.findUnique({ where: { id: params.id } });
    if (!approval) {
      throw appError("NOT_FOUND", "Approval request not found.", 404);
    }

    const access = await resolveWorkspaceAccess(prisma, params.userId, approval.workspaceId);
    assertPermission(access.permissions, "approval:decide");
    if (params.decision === "APPROVED") {
      assertPermission(access.permissions, "tool:execute");
    }

    if (approval.status !== "PENDING") {
      throw appError("CONFLICT", `Approval is already '${approval.status}' and cannot be re-decided.`, 409);
    }

    if (approval.expiresAt.getTime() <= Date.now()) {
      await agentPlatform.persistence.expireStaleApprovals(approval.workspaceId);
      throw appError("CONFLICT", "Approval request has expired.", 409);
    }

    // Integrity verification before persisting decision
    const intact = verifyApprovalRequestHash(approval.requestHash, {
      toolId: approval.toolKey,
      mcpServerId: approval.mcpServerId,
      args: approval.argumentsJson,
      workspaceId: approval.workspaceId,
      userId: approval.requestedById,
      agentRunId: approval.agentRunId,
      policyVersion: approval.policyVersion,
    });

    if (!intact) {
      await prisma.auditLog.create({
        data: {
          workspaceId: approval.workspaceId,
          organizationId: access.organizationId,
          actorUserId: params.userId,
          action: "approval.integrity_mismatch",
          resourceType: "tool_approval",
          resourceId: approval.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
          metadataJson: { toolKey: approval.toolKey },
        },
      });
      throw appError(
        "CONFLICT",
        "Approval integrity hash check failed; payload or policy context no longer matches.",
        409,
      );
    }

    const now = new Date();
    const updatedCount = await prisma.$transaction(async (tx) => {
      const res = await tx.toolApproval.updateMany({
        where: { id: approval.id, status: "PENDING", expiresAt: { gt: now } },
        data: { status: params.decision, decidedAt: now },
      });
      if (res.count === 0) return 0;

      await tx.approvalDecision.create({
        data: {
          approvalId: approval.id,
          decidedById: params.userId,
          decision: params.decision,
          ...(params.reason ? { reason: params.reason } : {}),
          ipAddress: params.ipAddress,
          correlationId: params.correlationId,
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: approval.workspaceId,
          organizationId: access.organizationId,
          actorUserId: params.userId,
          action: `approval.${params.decision.toLowerCase()}`,
          resourceType: "tool_approval",
          resourceId: approval.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
          metadataJson: {
            toolKey: approval.toolKey,
            agentRunId: approval.agentRunId,
            ...(params.reason ? { reason: params.reason } : {}),
          },
        },
      });
      return res.count;
    });

    if (updatedCount === 0) {
      throw appError("CONFLICT", "Approval was already processed or expired concurrently.", 409);
    }

    const updated = await prisma.toolApproval.findUniqueOrThrow({
      where: { id: approval.id },
      include: { decisions: true },
    });

    return { approval: updated, access };
  };

  router.post("/approvals/:id/approve", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const input = decideSchema.parse(req.body ?? {});
    const { approval, access } = await decideApproval({
      id,
      decision: "APPROVED",
      userId: req.principal!.userId,
      ...(input.reason ? { reason: input.reason } : {}),
      ipAddress: req.ip || "unknown",
      correlationId: req.correlationId,
    });

    if (input.autoResume && approval.agentRunId) {
      const run = await prisma.agentRun.findUnique({ where: { id: approval.agentRunId } });
      if (run && run.status === "WAITING_FOR_APPROVAL") {
        await agentPlatform.dispatchAgentExecution({
          runId: run.id,
          workspaceId: run.workspaceId,
          organizationId: run.organizationId,
          userId: req.principal!.userId,
          projectId: run.projectId,
          rbacPermissions: access.permissions,
          routingInput: {
            mode: input.provider ? "manual" : input.mode,
            ...(input.provider
              ? { provider: input.provider }
              : run.providerSlug
                ? { provider: run.providerSlug as "openai" }
                : {}),
            ...(input.modelId ? { modelId: input.modelId } : run.modelId ? { modelId: run.modelId } : {}),
          },
          correlationId: req.correlationId,
        });
      }
    }

    res.status(200).json({ approval });
  });

  router.post("/approvals/:id/reject", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const input = decideSchema.parse(req.body ?? {});
    const { approval, access } = await decideApproval({
      id,
      decision: "REJECTED",
      userId: req.principal!.userId,
      ...(input.reason ? { reason: input.reason } : {}),
      ipAddress: req.ip || "unknown",
      correlationId: req.correlationId,
    });

    if (input.autoResume && approval.agentRunId) {
      const run = await prisma.agentRun.findUnique({ where: { id: approval.agentRunId } });
      if (run && run.status === "WAITING_FOR_APPROVAL") {
        await agentPlatform.dispatchAgentExecution({
          runId: run.id,
          workspaceId: run.workspaceId,
          organizationId: run.organizationId,
          userId: req.principal!.userId,
          projectId: run.projectId,
          rbacPermissions: access.permissions,
          routingInput: {
            mode: input.provider ? "manual" : input.mode,
            ...(input.provider
              ? { provider: input.provider }
              : run.providerSlug
                ? { provider: run.providerSlug as "openai" }
                : {}),
            ...(input.modelId ? { modelId: input.modelId } : run.modelId ? { modelId: run.modelId } : {}),
          },
          correlationId: req.correlationId,
        });
      }
    }

    res.status(200).json({ approval });
  });

  return router;
};
