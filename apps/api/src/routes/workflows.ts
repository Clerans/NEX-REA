import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import {
  assertValidWorkflowGraph,
  WorkflowExecutionEngine,
  type WorkflowEdgeDefinition,
  type WorkflowNodeDefinition,
} from "@nexvision/workflows";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";
import type { HybridRetrievalService } from "../knowledge/hybridRetrievalService.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const nodeSchema = z.object({
  key: z.string().trim().min(1).max(120),
  type: z.enum([
    "TRIGGER_MANUAL",
    "TRIGGER_SCHEDULE",
    "TRIGGER_EVENT",
    "AI_GENERATE",
    "AGENT_SPECIALIST",
    "TOOL_CALL",
    "MCP_TOOL",
    "KNOWLEDGE_SEARCH",
    "LOGIC_CONDITION",
    "LOGIC_BRANCH",
    "LOGIC_LOOP",
    "LOGIC_DELAY",
    "LOGIC_MERGE",
    "OUTPUT_TEXT",
    "OUTPUT_REPORT",
    "OUTPUT_NOTIFICATION",
    "OUTPUT_SAVE_PROJECT",
  ]),
  label: z.string().trim().min(1).max(160),
  config: z.record(z.string(), z.unknown()).default({}),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
});

const edgeSchema = z.object({
  id: z.string().trim().min(1).max(120),
  source: z.string().trim().min(1).max(120),
  target: z.string().trim().min(1).max(120),
  conditionLabel: z.string().trim().max(40).optional(),
});

const createWorkflowSchema = z.object({
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).default(""),
  nodes: z.array(nodeSchema).min(1).max(50),
  edges: z.array(edgeSchema).max(200).default([]),
});

const updateWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).optional(),
  nodes: z.array(nodeSchema).min(1).max(50).optional(),
  edges: z.array(edgeSchema).max(200).optional(),
});

const runWorkflowSchema = z.object({
  input: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const createWorkflowsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly agentPlatform: AgentPlatformService;
  readonly retrievalService: HybridRetrievalService;
  readonly usageQuotaService?: UsageQuotaService;
}): Router => {
  const { prisma, authenticate, agentPlatform, retrievalService, usageQuotaService } = params;
  const router = Router();
  router.use(authenticate);

  router.get("/workflows", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "workflow:read");

    const workflows = await prisma.workflow.findMany({
      where: { workspaceId: access.workspaceId },
      include: {
        versions: { orderBy: { version: "desc" }, take: 1 },
        _count: { select: { executions: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    res.status(200).json({ workflows });
  });

  router.post("/workflows", async (req, res) => {
    const input = createWorkflowSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "workflow:manage");

    assertValidWorkflowGraph(
      input.nodes as WorkflowNodeDefinition[],
      input.edges as WorkflowEdgeDefinition[],
    );

    const created = await prisma.workflow.create({
      data: {
        workspaceId: access.workspaceId,
        organizationId: access.organizationId,
        projectId: input.projectId ?? null,
        name: input.name,
        description: input.description,
        status: "DRAFT",
        currentVersion: 1,
        createdById: req.principal!.userId,
        versions: {
          create: {
            version: 1,
            nodesJson: input.nodes as object,
            edgesJson: input.edges as object,
            createdById: req.principal!.userId,
            nodes: {
              create: input.nodes.map((n) => ({
                nodeKey: n.key,
                nodeType: n.type,
                label: n.label,
                configJson: n.config as object,
                positionJson: (n.position ?? { x: 100, y: 100 }) as object,
              })),
            },
          },
        },
      },
      include: { versions: { orderBy: { version: "desc" } } },
    });

    res.status(201).json({ workflow: created });
  });

  router.get("/workflows/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const wf = await prisma.workflow.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" } } },
    });
    if (!wf) throw appError("NOT_FOUND", "Workflow not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, wf.workspaceId);
    assertPermission(access.permissions, "workflow:read");
    res.status(200).json({ workflow: wf });
  });

  router.patch("/workflows/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const input = updateWorkflowSchema.parse(req.body);
    const wf = await prisma.workflow.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    if (!wf) throw appError("NOT_FOUND", "Workflow not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, wf.workspaceId);
    assertPermission(access.permissions, "workflow:manage");

    const latest = wf.versions[0]!;
    const nextNodes = (input.nodes ?? latest.nodesJson) as WorkflowNodeDefinition[];
    const nextEdges = (input.edges ?? latest.edgesJson) as WorkflowEdgeDefinition[];
    assertValidWorkflowGraph(nextNodes, nextEdges);

    const hasGraphEdit = input.nodes !== undefined || input.edges !== undefined;
    const nextVersion = hasGraphEdit ? wf.currentVersion + 1 : wf.currentVersion;

    const updated = await prisma.workflow.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        currentVersion: nextVersion,
        ...(hasGraphEdit
          ? {
              versions: {
                create: {
                  version: nextVersion,
                  nodesJson: nextNodes as unknown as object,
                  edgesJson: nextEdges as unknown as object,
                  createdById: req.principal!.userId,
                  nodes: {
                    create: nextNodes.map((n) => ({
                      nodeKey: n.key,
                      nodeType: n.type,
                      label: n.label,
                      configJson: n.config as object,
                      positionJson: (n.position ?? { x: 100, y: 100 }) as object,
                    })),
                  },
                },
              },
            }
          : {}),
      },
      include: { versions: { orderBy: { version: "desc" } } },
    });

    res.status(200).json({ workflow: updated });
  });

  router.post("/workflows/:id/publish", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const wf = await prisma.workflow.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    if (!wf || !wf.versions[0]) throw appError("NOT_FOUND", "Workflow not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, wf.workspaceId);
    assertPermission(access.permissions, "workflow:manage");

    const latest = wf.versions[0];
    assertValidWorkflowGraph(
      latest.nodesJson as unknown as WorkflowNodeDefinition[],
      latest.edgesJson as unknown as WorkflowEdgeDefinition[],
    );

    await prisma.$transaction([
      prisma.workflowVersion.update({ where: { id: latest.id }, data: { publishedAt: new Date() } }),
      prisma.workflow.update({ where: { id: wf.id }, data: { status: "PUBLISHED" } }),
    ]);

    const refreshed = await prisma.workflow.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" } } },
    });
    res.status(200).json({ workflow: refreshed });
  });

  router.post("/workflows/:id/run", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const input = runWorkflowSchema.parse(req.body);
    const wf = await prisma.workflow.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    if (!wf || !wf.versions[0]) throw appError("NOT_FOUND", "Workflow not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, wf.workspaceId);
    assertPermission(access.permissions, "workflow:run");

    if (wf.status !== "PUBLISHED") {
      throw appError("CONFLICT", "Workflow must be published before execution.", 409);
    }

    const version = wf.versions[0];
    const idempotencyKey = input.idempotencyKey ?? randomUUID();

    const existing = await prisma.workflowExecution.findUnique({
      where: { workspaceId_idempotencyKey: { workspaceId: access.workspaceId, idempotencyKey } },
      include: { nodeExecutions: true },
    });
    if (existing) {
      res.status(200).json({ execution: existing, deduplicated: true });
      return;
    }

    let reservationId: string | null = null;
    if (usageQuotaService && access.organizationId) {
      const reserved = await usageQuotaService.reserveQuota({
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        resourceType: "WORKFLOW_EXECUTION",
        unit: "EXECUTION",
        requestedQuantity: 1n,
        idempotencyKey: `workflow:${idempotencyKey}`,
      });
      reservationId = reserved.reservationId;
    }

    const exec = await prisma.workflowExecution.create({
      data: {
        workflowId: wf.id,
        workflowVersionId: version.id,
        workspaceId: access.workspaceId,
        createdById: req.principal!.userId,
        idempotencyKey,
        status: "RUNNING",
        inputJson: input.input as object,
        startedAt: new Date(),
      },
    });

    const engine = new WorkflowExecutionEngine({
      runAiNode: async ({ node, inputs }) => ({
        summary: `AI node '${node.label}' processed ${Object.keys(inputs).length} input key(s).`,
      }),
      runSpecialistNode: async ({ node, inputs }) => ({
        specialist: String(node.config.profileSlug ?? "workflow-agent"),
        summary: `Specialist node '${node.label}' completed.`,
        inputs,
      }),
      runToolNode: async ({ node }) => {
        const toolName = typeof node.config.toolName === "string" ? node.config.toolName : "";
        const { toolsWithDecisions } = await agentPlatform.resolveWorkspaceToolsAndPolicies({
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          userId: req.principal!.userId,
          projectId: wf.projectId,
          rbacPermissions: access.permissions,
        });
        const match = toolsWithDecisions.find((t) => t.tool.name === toolName || t.tool.id === toolName);
        if (!match) {
          return { status: "DENIED", reason: `Tool '${toolName}' not registered in workspace.` };
        }
        if (match.decision.decision === "DENY") {
          return { status: "DENIED", reason: match.decision.reason };
        }
        if (match.decision.decision === "ASK") {
          const toolExecId = randomUUID();
          await prisma.toolExecution.create({
            data: {
              id: toolExecId,
              workspaceId: access.workspaceId,
              organizationId: access.organizationId,
              requestedById: req.principal!.userId,
              toolKey: match.tool.name,
              idempotencyKey: `wf-${exec.id}-${node.key}`,
              status: "AWAITING_APPROVAL",
              inputJson: (node.config.args ?? {}) as object,
            },
          });
          const approval = await prisma.toolApproval.create({
            data: {
              workspaceId: access.workspaceId,
              toolExecutionId: toolExecId,
              requestedById: req.principal!.userId,
              toolKey: match.tool.name,
              toolName: match.tool.name,
              riskLevel: match.decision.effectiveRiskLevel,
              argumentsJson: (node.config.args ?? {}) as object,
              actionSummary: `Workflow '${wf.name}' node '${node.label}' invokes ${match.tool.name}`,
              expectedImpact: "Executes tool inside workflow automation",
              requestHash: `wf-${exec.id}-${node.key}`,
              policyVersion: match.decision.policyVersion,
              expiresAt: new Date(Date.now() + 30 * 60_000),
            },
          });
          return { status: "WAITING_FOR_APPROVAL", approvalId: approval.id };
        }
        return { status: "SUCCEEDED", output: { executedTool: match.tool.name } };
      },
      runKnowledgeSearch: async ({ node }) => {
        const query = typeof node.config.query === "string" ? node.config.query : wf.name;
        const resSearch = await retrievalService.searchWorkspaceKnowledge({
          workspaceId: access.workspaceId,
          userId: req.principal!.userId,
          ...(wf.projectId ? { projectId: wf.projectId } : {}),
          query,
          limit: 5,
        });
        return { citations: resSearch.citations.length };
      },
    });

    const result = await engine.execute({
      nodes: version.nodesJson as unknown as WorkflowNodeDefinition[],
      edges: version.edgesJson as unknown as WorkflowEdgeDefinition[],
      triggerInput: input.input,
    });

    for (const nr of result.nodeRecords) {
      await prisma.workflowNodeExecution.create({
        data: {
          executionId: exec.id,
          nodeKey: nr.nodeKey,
          nodeType: nr.nodeType,
          status: nr.status,
          ...(nr.output !== undefined ? { outputJson: nr.output as object } : {}),
          ...(nr.approvalId ? { approvalId: nr.approvalId } : {}),
          ...(nr.errorMessage ? { errorMessage: nr.errorMessage } : {}),
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
    }

    const updatedExec = await prisma.workflowExecution.update({
      where: { id: exec.id },
      data: {
        status: result.status,
        outputJson: (result.finalOutput ?? null) as object,
        errorMessage: result.errorMessage ?? null,
        completedAt: result.status === "WAITING_FOR_APPROVAL" ? null : new Date(),
      },
      include: { nodeExecutions: true },
    });

    if (usageQuotaService && access.organizationId && reservationId) {
      await usageQuotaService.commitQuota(reservationId, {
        organizationId: access.organizationId,
        workspaceId: access.workspaceId,
        userId: req.principal!.userId,
        actorType: "WORKFLOW",
        actorId: wf.id,
        rootExecutionId: exec.id,
        operationId: exec.id,
        idempotencyKey: `workflow:${exec.id}`,
        resourceType: "WORKFLOW_EXECUTION",
        operation: "workflow.run",
        quantity: 1n,
        unit: "EXECUTION",
        estimatedCostPicoUsd: 0n,
        estimatedCostMinor: 0n,
        currency: "USD",
        isBillable: true,
        metadata: {
          workflowId: wf.id,
          nodeCount: result.nodeRecords.length,
          status: result.status,
        },
      });
    }

    res.status(201).json({ execution: updatedExec });
  });

  router.get("/workflows/:id/executions", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const wf = await prisma.workflow.findUnique({ where: { id } });
    if (!wf) throw appError("NOT_FOUND", "Workflow not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, wf.workspaceId);
    assertPermission(access.permissions, "workflow:read");

    const executions = await prisma.workflowExecution.findMany({
      where: { workflowId: wf.id },
      include: { nodeExecutions: true },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    res.status(200).json({ executions });
  });

  return router;
};
