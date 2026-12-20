import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { computeApprovalRequestHash, verifyApprovalRequestHash } from "@nexvision/tools";
import { CodingWorkspaceManager, type ProposedFilePatch } from "@nexvision/coding";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createRepoSchema = z.object({
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  localPath: z.string().trim().min(1).max(1024),
  remoteUrl: z.string().trim().max(1024).optional(),
  defaultBranch: z.string().trim().min(1).max(120).default("main"),
});

const createCodingTaskSchema = z.object({
  workspaceId: z.string().uuid(),
  repositoryId: z.string().uuid(),
  taskPrompt: z.string().trim().min(1).max(8000),
  branchName: z.string().trim().min(1).max(160).default("agent/fix"),
  verifyCommand: z
    .object({
      command: z.enum(["git", "npm", "npx", "node"]),
      args: z.array(z.string().max(200)).max(12),
    })
    .optional(),
  proposedPatches: z
    .array(
      z.object({
        relativePath: z.string().trim().min(1).max(500),
        proposedContent: z.string().max(256 * 1024),
      }),
    )
    .max(20)
    .default([]),
});

const assertAllowedRepoRoot = async (localPath: string, allowedRoots: readonly string[]): Promise<string> => {
  const realTarget = await fs.realpath(localPath).catch(() => {
    throw appError("VALIDATION_ERROR", `Repository path '${localPath}' does not exist.`, 400);
  });
  if (allowedRoots.length > 0) {
    const ok = await Promise.all(
      allowedRoots.map(async (root) => {
        try {
          const realRoot = await fs.realpath(root);
          const rel = path.relative(realRoot, realTarget);
          return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
        } catch {
          return false;
        }
      }),
    );
    if (!ok.some(Boolean)) {
      throw appError("FORBIDDEN", "Repository path is outside ALLOWED_CODING_REPO_ROOTS.", 403);
    }
  }
  return realTarget;
};

export const createCodingRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly config: AppConfig;
  readonly usageQuotaService?: UsageQuotaService;
}): Router => {
  const { prisma, authenticate, config, usageQuotaService } = params;
  const router = Router();
  router.use(authenticate);

  router.get("/coding/repositories", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "coding:run");

    const repositories = await prisma.repositoryConnection.findMany({
      where: { workspaceId: access.workspaceId },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ repositories });
  });

  router.post("/coding/repositories", async (req, res) => {
    if (!config.enableCodingAgent) {
      throw appError("FORBIDDEN", "Coding agent is disabled in this environment.", 403);
    }
    const input = createRepoSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "coding:run");

    const realPath = await assertAllowedRepoRoot(input.localPath, config.allowedCodingRepoRoots);
    const repo = await prisma.repositoryConnection.create({
      data: {
        workspaceId: access.workspaceId,
        projectId: input.projectId ?? null,
        name: input.name,
        localPath: realPath,
        remoteUrl: input.remoteUrl ?? null,
        defaultBranch: input.defaultBranch,
        createdById: req.principal!.userId,
      },
    });
    res.status(201).json({ repository: repo });
  });

  router.get("/coding/tasks", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "coding:run");

    const tasks = await prisma.codingWorkspace.findMany({
      where: { workspaceId: access.workspaceId },
      include: {
        repository: { select: { id: true, name: true, defaultBranch: true } },
        changeSets: { orderBy: { createdAt: "desc" }, take: 1 },
        executionRecords: { orderBy: { createdAt: "desc" }, take: 5 },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.status(200).json({ tasks });
  });

  router.post("/coding/tasks", async (req, res) => {
    if (!config.enableCodingAgent) {
      throw appError("FORBIDDEN", "Coding agent is disabled in this environment.", 403);
    }
    const input = createCodingTaskSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "coding:run");

    const repo = await prisma.repositoryConnection.findUnique({ where: { id: input.repositoryId } });
    if (!repo || repo.workspaceId !== access.workspaceId || !repo.enabled) {
      throw appError("NOT_FOUND", "Authorized repository connection not found.", 404);
    }

    const mgr = new CodingWorkspaceManager(repo.localPath);
    const files = await mgr.listFiles(100);
    const codingOpId = randomUUID();
    let reservationId: string | null = null;
    if (usageQuotaService && access.organizationId) {
      const reserved = await usageQuotaService.reserveQuota({
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        resourceType: "TOOL_EXECUTION",
        unit: "EXECUTION",
        requestedQuantity: 1n,
        idempotencyKey: `coding:${codingOpId}`,
      });
      reservationId = reserved.reservationId;
    }

    const task = await prisma.codingWorkspace.create({
      data: {
        workspaceId: access.workspaceId,
        repositoryId: repo.id,
        createdById: req.principal!.userId,
        taskPrompt: input.taskPrompt,
        branchName: input.branchName,
        workingDir: repo.localPath,
        status: "ANALYZING",
      },
    });
    if (usageQuotaService && access.organizationId && reservationId) {
      await usageQuotaService.commitQuota(reservationId, {
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        actorType: "USER",
        actorId: req.principal!.userId,
        rootExecutionId: task.id,
        operationId: task.id,
        idempotencyKey: `coding:${codingOpId}`,
        resourceType: "TOOL_EXECUTION",
        operation: "coding.task",
        quantity: 1n,
        unit: "EXECUTION",
        estimatedCostPicoUsd: 0n,
        estimatedCostMinor: 0n,
        currency: "USD",
        isBillable: true,
        metadata: { repositoryId: repo.id, branchName: input.branchName },
      });
    }

    if (input.verifyCommand) {
      const execResult = await mgr.runAllowedCommand(input.verifyCommand.command, input.verifyCommand.args);
      await prisma.codeExecutionRecord.create({
        data: {
          codingWorkspaceId: task.id,
          workspaceId: access.workspaceId,
          command: execResult.command,
          argsJson: [...execResult.args],
          exitCode: execResult.exitCode,
          stdout: execResult.stdout,
          stderr: execResult.stderr,
          durationMs: execResult.durationMs,
        },
      });
    }

    let finalStatus: "COMPLETED" | "AWAITING_APPROVAL" = "COMPLETED";
    if (input.proposedPatches.length > 0) {
      const patchesWithOrig: ProposedFilePatch[] = [];
      for (const p of input.proposedPatches) {
        let orig: string | null = null;
        try {
          orig = await mgr.readFile(p.relativePath);
        } catch {
          orig = null;
        }
        patchesWithOrig.push({
          relativePath: p.relativePath,
          originalContent: orig,
          proposedContent: p.proposedContent,
        });
      }

      const diff = await mgr.generateUnifiedDiff(patchesWithOrig);
      const argsPayload = {
        codingTaskId: task.id,
        repositoryId: repo.id,
        changedFiles: diff.changedFiles,
      };
      const execId = randomUUID();
      await prisma.toolExecution.create({
        data: {
          id: execId,
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          requestedById: req.principal!.userId,
          toolKey: "builtin.coding.apply_patch",
          idempotencyKey: `coding-patch-${task.id}`,
          status: "AWAITING_APPROVAL",
          inputJson: argsPayload,
        },
      });

      const requestHash = computeApprovalRequestHash({
        workspaceId: access.workspaceId,
        agentRunId: null,
        userId: req.principal!.userId,
        toolId: "builtin.coding.apply_patch",
        mcpServerId: null,
        args: argsPayload,
        policyVersion: 1,
      });

      const approval = await prisma.toolApproval.create({
        data: {
          workspaceId: access.workspaceId,
          toolExecutionId: execId,
          requestedById: req.principal!.userId,
          toolKey: "builtin.coding.apply_patch",
          toolName: "Apply Repository Patch",
          riskLevel: "HIGH",
          argumentsJson: argsPayload,
          actionSummary: `Apply patch to ${diff.changedFiles.join(", ")} in ${repo.name}`,
          expectedImpact: "Modifies files inside authorized repository working directory",
          requestHash,
          policyVersion: 1,
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });

      await prisma.codeChangeSet.create({
        data: {
          codingWorkspaceId: task.id,
          workspaceId: access.workspaceId,
          changedFilesJson: [...diff.changedFiles],
          patchesJson: patchesWithOrig as unknown as object,
          diffText: diff.diffText,
          approvalId: approval.id,
          status: "PENDING_APPROVAL",
        },
      });
      finalStatus = "AWAITING_APPROVAL";
    }

    const updated = await prisma.codingWorkspace.update({
      where: { id: task.id },
      data: {
        status: finalStatus,
        summary: `Inspected ${files.length} repository file(s).${finalStatus === "AWAITING_APPROVAL" ? " Patch staged for human approval." : ""}`,
        ...(finalStatus === "COMPLETED" ? { completedAt: new Date() } : {}),
      },
      include: {
        changeSets: true,
        executionRecords: true,
        repository: { select: { id: true, name: true, defaultBranch: true } },
      },
    });

    res.status(201).json({ task: updated });
  });

  router.get("/coding/tasks/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const task = await prisma.codingWorkspace.findUnique({
      where: { id },
      include: { changeSets: true, executionRecords: true, repository: true },
    });
    if (!task) throw appError("NOT_FOUND", "Coding task not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, task.workspaceId);
    assertPermission(access.permissions, "coding:run");
    res.status(200).json({ task });
  });

  router.get("/coding/tasks/:id/diff", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const task = await prisma.codingWorkspace.findUnique({
      where: { id },
      include: { changeSets: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (!task) throw appError("NOT_FOUND", "Coding task not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, task.workspaceId);
    assertPermission(access.permissions, "coding:run");
    res.status(200).json({ changeSet: task.changeSets[0] ?? null });
  });

  router.post("/coding/tasks/:id/cancel", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const task = await prisma.codingWorkspace.findUnique({ where: { id } });
    if (!task) throw appError("NOT_FOUND", "Coding task not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, task.workspaceId);
    assertPermission(access.permissions, "coding:run");
    const updated = await prisma.codingWorkspace.update({
      where: { id },
      data: { status: "CANCELLED", completedAt: new Date() },
    });
    res.status(200).json({ task: updated });
  });

  router.post("/coding/tasks/:id/approve-changes", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const task = await prisma.codingWorkspace.findUnique({
      where: { id },
      include: { repository: true, changeSets: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (!task) throw appError("NOT_FOUND", "Coding task not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, task.workspaceId);
    assertPermission(access.permissions, "coding:approve");

    const changeSet = task.changeSets[0];
    if (!changeSet || changeSet.status !== "PENDING_APPROVAL" || !changeSet.approvalId) {
      throw appError("CONFLICT", "No pending change set awaiting approval.", 409);
    }

    const approval = await prisma.toolApproval.findUnique({ where: { id: changeSet.approvalId } });
    if (!approval || approval.status !== "PENDING" || approval.expiresAt.getTime() <= Date.now()) {
      throw appError("CONFLICT", "Associated patch approval is invalid or expired.", 409);
    }

    const integrityOk = verifyApprovalRequestHash(approval.requestHash, {
      workspaceId: approval.workspaceId,
      agentRunId: approval.agentRunId,
      userId: approval.requestedById,
      toolId: approval.toolKey,
      mcpServerId: approval.mcpServerId,
      args: approval.argumentsJson,
      policyVersion: approval.policyVersion,
    });
    if (!integrityOk) {
      throw appError("CONFLICT", "Approval integrity verification failed.", 409);
    }

    const patches = changeSet.patchesJson as unknown as ProposedFilePatch[];
    const mgr = new CodingWorkspaceManager(task.repository.localPath);
    const appliedFiles = await mgr.applyApprovedPatches(patches);

    await prisma.$transaction([
      prisma.toolApproval.update({
        where: { id: approval.id },
        data: { status: "APPROVED", decidedAt: new Date() },
      }),
      prisma.approvalDecision.create({
        data: {
          approvalId: approval.id,
          decidedById: req.principal!.userId,
          decision: "APPROVED",
          reason: "Approved via coding workspace diff review.",
          correlationId: req.correlationId,
        },
      }),
      prisma.codeChangeSet.update({
        where: { id: changeSet.id },
        data: { status: "APPLIED", appliedAt: new Date() },
      }),
      prisma.codingWorkspace.update({
        where: { id: task.id },
        data: { status: "COMPLETED", completedAt: new Date() },
      }),
    ]);

    res.status(200).json({ applied: true, appliedFiles });
  });

  return router;
};
