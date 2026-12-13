import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireOrganizationPermission, requireWorkspacePermission } from "../middleware/authorize.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";

const upsertWorkspacePolicySchema = z.object({
  toolKey: z.string().trim().min(1).max(220),
  enabled: z.boolean().default(true),
  policyOverride: z.enum(["AUTO", "ASK", "DENY"]).default("ASK"),
  riskOverride: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  maxTimeoutMs: z.number().int().min(500).max(120_000).optional(),
});

const upsertOrgPolicySchema = z.object({
  toolKeyPattern: z.string().trim().min(1).max(220),
  enabled: z.boolean().default(true),
  effect: z.enum(["ALLOW", "REQUIRE_APPROVAL", "DENY"]),
  minRiskLevel: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
});

export const createToolsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly agentPlatform: AgentPlatformService;
}): Router => {
  const { prisma, authenticate, agentPlatform } = params;
  const router = Router();

  router.use(authenticate);

  const listToolsHandler: RequestHandler = async (req, res) => {
    const rawWs =
      (req.params.workspaceId as string | undefined) ??
      (typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined);
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "tool:read");

    const { toolsWithDecisions } = await agentPlatform.resolveWorkspaceToolsAndPolicies({
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
      userId: req.principal!.userId,
      projectId: typeof req.query.projectId === "string" ? req.query.projectId : null,
      rbacPermissions: access.permissions,
    });

    res.status(200).json({
      tools: toolsWithDecisions.map(({ tool, decision }) => ({
        id: tool.id,
        name: tool.name,
        description: tool.description,
        version: tool.version,
        category: tool.category,
        source: tool.source,
        mcpServerId: tool.mcpServerId ?? null,
        riskLevel: tool.riskLevel,
        effectiveRiskLevel: decision.effectiveRiskLevel,
        executionMode: tool.executionMode,
        defaultPolicy: tool.permissionPolicy,
        effectiveDecision: decision.decision,
        decisionReason: decision.reason,
        policyVersion: decision.policyVersion,
        timeoutMs: tool.timeoutMs,
        enabled: tool.enabled,
        inputSchema: tool.inputJsonSchema,
      })),
    });
  };

  router.get("/workspaces/:workspaceId/tools", listToolsHandler);
  router.get("/tools", listToolsHandler);

  router.get("/tools/:id", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined;
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query param is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "tool:read");

    const { toolsWithDecisions } = await agentPlatform.resolveWorkspaceToolsAndPolicies({
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
      userId: req.principal!.userId,
      projectId: null,
      rbacPermissions: access.permissions,
    });

    const found = toolsWithDecisions.find((t) => t.tool.id === req.params.id || t.tool.name === req.params.id);
    if (!found) throw appError("NOT_FOUND", "Tool not found in workspace.", 404);

    res.status(200).json({
      tool: {
        id: found.tool.id,
        name: found.tool.name,
        description: found.tool.description,
        source: found.tool.source,
        riskLevel: found.tool.riskLevel,
        effectiveRiskLevel: found.decision.effectiveRiskLevel,
        effectiveDecision: found.decision.decision,
        decisionReason: found.decision.reason,
        policyVersion: found.decision.policyVersion,
        inputSchema: found.tool.inputJsonSchema,
      },
    });
  });

  router.get(
    "/workspaces/:workspaceId/tool-policies",
    requireWorkspacePermission(prisma, "tool:read"),
    async (req, res) => {
      const policies = await prisma.workspaceToolPolicy.findMany({
        where: { workspaceId: req.workspaceAccess!.workspaceId },
        orderBy: { toolKey: "asc" },
      });
      res.status(200).json({ policies });
    },
  );

  router.put(
    "/workspaces/:workspaceId/tool-policies",
    requireWorkspacePermission(prisma, "tool:manage"),
    async (req, res) => {
      const input = upsertWorkspacePolicySchema.parse(req.body);
      const workspaceId = req.workspaceAccess!.workspaceId;

      const existing = await prisma.workspaceToolPolicy.findUnique({
        where: { workspaceId_toolKey: { workspaceId, toolKey: input.toolKey } },
      });
      const nextVersion = (existing?.policyVersion ?? 0) + 1;

      const saved = await prisma.workspaceToolPolicy.upsert({
        where: { workspaceId_toolKey: { workspaceId, toolKey: input.toolKey } },
        update: {
          enabled: input.enabled,
          policyOverride: input.policyOverride,
          riskOverride: input.riskOverride ?? null,
          maxTimeoutMs: input.maxTimeoutMs ?? null,
          policyVersion: nextVersion,
        },
        create: {
          workspaceId,
          toolKey: input.toolKey,
          enabled: input.enabled,
          policyOverride: input.policyOverride,
          ...(input.riskOverride ? { riskOverride: input.riskOverride } : {}),
          ...(input.maxTimeoutMs ? { maxTimeoutMs: input.maxTimeoutMs } : {}),
          policyVersion: 1,
        },
      });

      await prisma.auditLog.create({
        data: {
          workspaceId,
          organizationId: req.workspaceAccess!.organizationId,
          actorUserId: req.principal!.userId,
          action: "tool.workspace_policy_updated",
          resourceType: "workspace_tool_policy",
          resourceId: saved.id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: {
            toolKey: input.toolKey,
            policyOverride: input.policyOverride,
            enabled: input.enabled,
            policyVersion: saved.policyVersion,
          },
        },
      });

      res.status(200).json({ policy: saved });
    },
  );

  router.get(
    "/organizations/:orgId/tool-policies",
    requireOrganizationPermission(prisma, "org:read"),
    async (req, res) => {
      const policies = await prisma.organizationToolPolicy.findMany({
        where: { organizationId: req.organizationAccess!.organizationId },
        orderBy: { toolKeyPattern: "asc" },
      });
      res.status(200).json({ policies });
    },
  );

  router.put(
    "/organizations/:orgId/tool-policies",
    requireOrganizationPermission(prisma, "org:manage"),
    async (req, res) => {
      const input = upsertOrgPolicySchema.parse(req.body);
      const organizationId = req.organizationAccess!.organizationId;

      const existing = await prisma.organizationToolPolicy.findUnique({
        where: {
          organizationId_toolKeyPattern: { organizationId, toolKeyPattern: input.toolKeyPattern },
        },
      });
      const nextVersion = (existing?.policyVersion ?? 0) + 1;

      const saved = await prisma.organizationToolPolicy.upsert({
        where: {
          organizationId_toolKeyPattern: { organizationId, toolKeyPattern: input.toolKeyPattern },
        },
        update: {
          enabled: input.enabled,
          effect: input.effect,
          minRiskLevel: input.minRiskLevel ?? null,
          policyVersion: nextVersion,
        },
        create: {
          organizationId,
          toolKeyPattern: input.toolKeyPattern,
          enabled: input.enabled,
          effect: input.effect,
          ...(input.minRiskLevel ? { minRiskLevel: input.minRiskLevel } : {}),
          policyVersion: 1,
        },
      });

      await prisma.auditLog.create({
        data: {
          organizationId,
          actorUserId: req.principal!.userId,
          action: "tool.organization_policy_updated",
          resourceType: "organization_tool_policy",
          resourceId: saved.id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: {
            toolKeyPattern: input.toolKeyPattern,
            effect: input.effect,
            enabled: input.enabled,
          },
        },
      });

      res.status(200).json({ policy: saved });
    },
  );

  return router;
};
