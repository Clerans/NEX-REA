import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { validateMcpHttpEndpoint, validateMcpStdioConfig } from "@nexvision/mcp";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createMcpServerSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  transportType: z.enum(["STREAMABLE_HTTP", "STDIO"]),
  endpointUrl: z.string().trim().max(1024).optional(),
  command: z.string().trim().max(512).optional(),
  args: z.array(z.string().max(2048)).max(32).optional(),
  envKeys: z.record(z.string(), z.string()).optional(),
  allowLocalhost: z.boolean().default(false),
  enabled: z.boolean().default(true),
  authType: z.enum(["BEARER", "CUSTOM_HEADER"]).default("BEARER"),
  authToken: z.string().min(1).max(4096).optional(),
});

const updateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  endpointUrl: z.string().trim().max(1024).optional(),
  allowLocalhost: z.boolean().optional(),
  enabled: z.boolean().optional(),
  authType: z.enum(["BEARER", "CUSTOM_HEADER"]).optional(),
  authToken: z.string().min(1).max(4096).optional(),
});

const formatServerDto = (row: {
  id: string;
  workspaceId: string;
  organizationId: string | null;
  name: string;
  description: string | null;
  transportType: string;
  endpointUrl: string | null;
  command: string | null;
  argsJson: unknown;
  allowLocalhost: boolean;
  enabled: boolean;
  status: string;
  lastError: string | null;
  lastConnectedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  credentials?: ReadonlyArray<{ id: string; authType: string; keyMask: string }>;
  _count?: { tools: number };
}) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  organizationId: row.organizationId,
  name: row.name,
  description: row.description,
  transportType: row.transportType,
  endpointUrl: row.endpointUrl,
  command: row.command,
  args: Array.isArray(row.argsJson) ? row.argsJson : [],
  allowLocalhost: row.allowLocalhost,
  enabled: row.enabled,
  status: row.status,
  lastError: row.lastError,
  lastConnectedAt: row.lastConnectedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  toolCount: row._count?.tools ?? 0,
  credentials: (row.credentials ?? []).map((c) => ({
    id: c.id,
    authType: c.authType,
    keyMask: c.keyMask,
  })),
});

export const createMcpRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly agentPlatform: AgentPlatformService;
}): Router => {
  const { prisma, authenticate, agentPlatform } = params;
  const router = Router();

  router.use(authenticate);

  const listServersHandler: RequestHandler = async (req, res) => {
    const rawWs =
      (req.params.workspaceId as string | undefined) ??
      (typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined);
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "mcp:read");

    const servers = await prisma.mcpServer.findMany({
      where: { workspaceId: access.workspaceId },
      include: {
        credentials: { select: { id: true, authType: true, keyMask: true } },
        _count: { select: { tools: { where: { isPresent: true } } } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ servers: servers.map(formatServerDto) });
  };

  router.get("/workspaces/:workspaceId/mcp/servers", listServersHandler);
  router.get("/mcp/servers", listServersHandler);

  const createServerHandler: RequestHandler = async (req, res) => {
    const input = createMcpServerSchema.parse(req.body);
    const rawWs = (req.params.workspaceId as string | undefined) ?? input.workspaceId;
    if (!rawWs || !z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "mcp:manage");

    const hostPolicy = agentPlatform.mcpHost.securityPolicy;

    if (input.transportType === "STREAMABLE_HTTP") {
      if (!input.endpointUrl) {
        throw appError("VALIDATION_ERROR", "endpointUrl is required for STREAMABLE_HTTP servers.", 400);
      }
      await validateMcpHttpEndpoint(input.endpointUrl, hostPolicy, input.allowLocalhost);
    } else {
      validateMcpStdioConfig({
        command: input.command,
        args: input.args,
        envOverrides: input.envKeys,
        policy: hostPolicy,
      });
    }

    const created = await prisma.mcpServer.create({
      data: {
        workspaceId: access.workspaceId,
        organizationId: access.organizationId,
        name: input.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        transportType: input.transportType,
        ...(input.endpointUrl ? { endpointUrl: input.endpointUrl } : {}),
        ...(input.command ? { command: input.command } : {}),
        ...(input.args ? { argsJson: input.args } : {}),
        ...(input.envKeys ? { envKeysJson: input.envKeys } : {}),
        allowLocalhost: input.allowLocalhost,
        enabled: input.enabled,
        createdById: req.principal!.userId,
      },
    });

    if (input.authToken) {
      await agentPlatform.storeMcpServerCredential({
        serverId: created.id,
        workspaceId: access.workspaceId,
        authType: input.authType,
        secretValue: input.authToken,
      });
    }

    await prisma.auditLog.create({
      data: {
        workspaceId: access.workspaceId,
        organizationId: access.organizationId,
        actorUserId: req.principal!.userId,
        action: "mcp.server_created",
        resourceType: "mcp_server",
        resourceId: created.id,
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
        metadataJson: { name: created.name, transportType: created.transportType },
      },
    });

    const full = await prisma.mcpServer.findUniqueOrThrow({
      where: { id: created.id },
      include: {
        credentials: { select: { id: true, authType: true, keyMask: true } },
        _count: { select: { tools: true } },
      },
    });
    res.status(201).json({ server: formatServerDto(full) });
  };

  router.post("/workspaces/:workspaceId/mcp/servers", createServerHandler);
  router.post("/mcp/servers", createServerHandler);

  router.get("/mcp/servers/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const server = await prisma.mcpServer.findUnique({
      where: { id },
      include: {
        credentials: { select: { id: true, authType: true, keyMask: true } },
        _count: { select: { tools: { where: { isPresent: true } } } },
      },
    });
    if (!server) throw appError("NOT_FOUND", "MCP server not found.", 404);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, server.workspaceId);
    assertPermission(access.permissions, "mcp:read");
    res.status(200).json({ server: formatServerDto(server) });
  });

  router.patch("/mcp/servers/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const input = updateMcpServerSchema.parse(req.body);
    const server = await prisma.mcpServer.findUnique({ where: { id } });
    if (!server) throw appError("NOT_FOUND", "MCP server not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, server.workspaceId);
    assertPermission(access.permissions, "mcp:manage");

    if (input.endpointUrl && server.transportType === "STREAMABLE_HTTP") {
      const hostPolicy = agentPlatform.mcpHost.securityPolicy;
      await validateMcpHttpEndpoint(input.endpointUrl, hostPolicy, input.allowLocalhost ?? server.allowLocalhost);
    }

    await prisma.mcpServer.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.endpointUrl !== undefined ? { endpointUrl: input.endpointUrl } : {}),
        ...(input.allowLocalhost !== undefined ? { allowLocalhost: input.allowLocalhost } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      },
    });

    if (input.authToken) {
      await agentPlatform.storeMcpServerCredential({
        serverId: id,
        workspaceId: server.workspaceId,
        authType: input.authType ?? "BEARER",
        secretValue: input.authToken,
      });
    }

    const updated = await prisma.mcpServer.findUniqueOrThrow({
      where: { id },
      include: {
        credentials: { select: { id: true, authType: true, keyMask: true } },
        _count: { select: { tools: { where: { isPresent: true } } } },
      },
    });
    res.status(200).json({ server: formatServerDto(updated) });
  });

  router.delete("/mcp/servers/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const server = await prisma.mcpServer.findUnique({ where: { id } });
    if (!server) throw appError("NOT_FOUND", "MCP server not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, server.workspaceId);
    assertPermission(access.permissions, "mcp:manage");

    await agentPlatform.mcpHost.disconnect(id);
    await prisma.mcpServer.delete({ where: { id } });

    await prisma.auditLog.create({
      data: {
        workspaceId: server.workspaceId,
        organizationId: server.organizationId,
        actorUserId: req.principal!.userId,
        action: "mcp.server_deleted",
        resourceType: "mcp_server",
        resourceId: id,
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
        metadataJson: { name: server.name },
      },
    });

    res.status(204).send();
  });

  const connectAndSyncTools = async (serverId: string, userId: string, correlationId: string, ipAddress: string) => {
    const server = await prisma.mcpServer.findUnique({ where: { id: serverId } });
    if (!server) throw appError("NOT_FOUND", "MCP server not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, userId, server.workspaceId);
    assertPermission(access.permissions, "mcp:manage");

    await prisma.mcpServer.update({ where: { id: serverId }, data: { status: "CONNECTING", lastError: null } });
    try {
      const cfg = await agentPlatform.buildMcpServerConfig(serverId, server.workspaceId);
      const session = await agentPlatform.mcpHost.connectAndDiscover(cfg);

      await prisma.$transaction(async (tx) => {
        await tx.mcpConnection.create({
          data: {
            serverId,
            status: "CONNECTED",
            serverName: session.serverName ?? null,
            serverVersion: session.serverVersion ?? null,
            capabilitiesJson: session.protocolCapabilities as object,
          },
        });
        await tx.mcpToolRegistration.updateMany({
          where: { serverId },
          data: { isPresent: false },
        });
        for (const tool of session.discoveredTools) {
          await tx.mcpToolRegistration.upsert({
            where: { serverId_externalName: { serverId, externalName: tool.externalName } },
            update: {
              normalizedToolKey: tool.normalizedToolId,
              description: tool.description,
              inputSchemaJson: tool.inputSchema as object,
              ...(tool.outputSchema ? { outputSchemaJson: tool.outputSchema as object } : {}),
              ...(tool.annotations ? { annotationsJson: tool.annotations as object } : {}),
              assignedRiskLevel: tool.assignedRiskLevel,
              isPresent: true,
              lastSeenAt: new Date(),
            },
            create: {
              serverId,
              workspaceId: server.workspaceId,
              externalName: tool.externalName,
              normalizedToolKey: tool.normalizedToolId,
              description: tool.description,
              inputSchemaJson: tool.inputSchema as object,
              ...(tool.outputSchema ? { outputSchemaJson: tool.outputSchema as object } : {}),
              ...(tool.annotations ? { annotationsJson: tool.annotations as object } : {}),
              assignedRiskLevel: tool.assignedRiskLevel,
              isPresent: true,
            },
          });
        }
        await tx.mcpServer.update({
          where: { id: serverId },
          data: { status: "CONNECTED", lastError: null, lastConnectedAt: new Date() },
        });
        await tx.auditLog.create({
          data: {
            workspaceId: server.workspaceId,
            organizationId: server.organizationId,
            actorUserId: userId,
            action: "mcp.server_connected",
            resourceType: "mcp_server",
            resourceId: serverId,
            correlationId,
            ipAddress,
            metadataJson: { discoveredTools: session.discoveredTools.length },
          },
        });
      });

      return session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "MCP connection failed";
      await prisma.mcpServer.update({
        where: { id: serverId },
        data: { status: "ERROR", lastError: msg.slice(0, 1000) },
      });
      throw err;
    }
  };

  router.post("/mcp/servers/:id/connect", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const session = await connectAndSyncTools(id, req.principal!.userId, req.correlationId, req.ip || "unknown");
    res.status(200).json({ session });
  });

  router.post("/mcp/servers/:id/refresh-tools", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const session = await connectAndSyncTools(id, req.principal!.userId, req.correlationId, req.ip || "unknown");
    res.status(200).json({ session });
  });

  router.post("/mcp/servers/:id/disconnect", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const server = await prisma.mcpServer.findUnique({ where: { id } });
    if (!server) throw appError("NOT_FOUND", "MCP server not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, server.workspaceId);
    assertPermission(access.permissions, "mcp:manage");

    await agentPlatform.mcpHost.disconnect(id);
    await prisma.mcpServer.update({ where: { id }, data: { status: "DISCONNECTED" } });
    await prisma.mcpConnection.updateMany({
      where: { serverId: id, disconnectedAt: null },
      data: { status: "DISCONNECTED", disconnectedAt: new Date() },
    });

    res.status(200).json({ status: "DISCONNECTED" });
  });

  router.get("/mcp/servers/:id/tools", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const server = await prisma.mcpServer.findUnique({ where: { id } });
    if (!server) throw appError("NOT_FOUND", "MCP server not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, server.workspaceId);
    assertPermission(access.permissions, "mcp:read");

    const tools = await prisma.mcpToolRegistration.findMany({
      where: { serverId: id, isPresent: true },
      orderBy: { externalName: "asc" },
    });
    res.status(200).json({ tools });
  });

  return router;
};
