import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { BUILTIN_AGENT_PROFILES } from "@nexvision/agent-profiles";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createProfileSchema = z.object({
  workspaceId: z.string().uuid(),
  slug: z.string().trim().min(2).max(120).regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(500).default(""),
  category: z.enum(["RESEARCH", "ENGINEERING", "ANALYSIS", "DOCUMENTATION", "BUSINESS", "WORKFLOW", "CUSTOM"]).default("CUSTOM"),
  systemInstruction: z.string().trim().min(1).max(16_000),
  defaultProvider: z.string().trim().max(64).nullable().optional(),
  defaultModel: z.string().trim().max(200).nullable().optional(),
  allowedProviders: z.array(z.string()).default(["openai", "anthropic", "gemini", "openrouter", "ollama"]),
  allowedTools: z.array(z.string()).default([]),
  allowedMcpServers: z.array(z.string()).default([]),
  riskCeiling: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
  maxSteps: z.number().int().min(1).max(20).default(8),
  maxToolCalls: z.number().int().min(1).max(30).default(12),
  maxInputTokens: z.number().int().min(1000).max(250_000).default(90_000),
  maxOutputTokens: z.number().int().min(500).max(64_000).default(16_000),
  maxCostPicoUsd: z.string().regex(/^\d+$/).default("350000000000"),
  maxRuntimeMs: z.number().int().min(5000).max(300_000).default(120_000),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(500).optional(),
  enabled: z.boolean().optional(),
  systemInstruction: z.string().trim().min(1).max(16_000).optional(),
  allowedTools: z.array(z.string()).optional(),
  allowedMcpServers: z.array(z.string()).optional(),
  riskCeiling: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  maxSteps: z.number().int().min(1).max(20).optional(),
  maxToolCalls: z.number().int().min(1).max(30).optional(),
  restoreVersion: z.number().int().min(1).optional(),
});

const serializeProfile = (p: {
  id: string;
  workspaceId: string;
  organizationId: string | null;
  slug: string;
  name: string;
  description: string;
  category: string;
  isBuiltin: boolean;
  enabled: boolean;
  currentVersion: number;
  createdAt: Date;
  updatedAt: Date;
  versions?: ReadonlyArray<{
    version: number;
    systemInstruction: string;
    defaultProvider: string | null;
    defaultModel: string | null;
    allowedProvidersJson: unknown;
    allowedToolsJson: unknown;
    allowedMcpServersJson: unknown;
    riskCeiling: string;
    maxSteps: number;
    maxToolCalls: number;
    maxInputTokens: number;
    maxOutputTokens: number;
    maxCostPicoUsd: bigint;
    maxRuntimeMs: number;
    contextConfigJson: unknown;
  }>;
}) => {
  const latest = p.versions?.find((v) => v.version === p.currentVersion) ?? p.versions?.[0];
  return {
    id: p.id,
    workspaceId: p.workspaceId,
    organizationId: p.organizationId,
    slug: p.slug,
    name: p.name,
    description: p.description,
    category: p.category,
    isBuiltin: p.isBuiltin,
    enabled: p.enabled,
    currentVersion: p.currentVersion,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    spec: latest
      ? {
          version: latest.version,
          systemInstruction: latest.systemInstruction,
          defaultProvider: latest.defaultProvider,
          defaultModel: latest.defaultModel,
          allowedProviders: latest.allowedProvidersJson,
          allowedTools: latest.allowedToolsJson,
          allowedMcpServers: latest.allowedMcpServersJson,
          riskCeiling: latest.riskCeiling,
          maxSteps: latest.maxSteps,
          maxToolCalls: latest.maxToolCalls,
          maxInputTokens: latest.maxInputTokens,
          maxOutputTokens: latest.maxOutputTokens,
          maxCostPicoUsd: latest.maxCostPicoUsd.toString(),
          maxRuntimeMs: latest.maxRuntimeMs,
          contextConfig: latest.contextConfigJson,
        }
      : null,
  };
};

export const ensureBuiltinProfilesForWorkspace = async (
  prisma: PrismaClient,
  workspaceId: string,
  organizationId: string | null,
  userId: string,
): Promise<void> => {
  const existing = await prisma.agentProfile.findMany({
    where: { workspaceId, isBuiltin: true },
    select: { slug: true },
  });
  const existingSlugs = new Set(existing.map((e) => e.slug));
  for (const b of BUILTIN_AGENT_PROFILES) {
    if (existingSlugs.has(b.slug)) continue;
    await prisma.agentProfile.create({
      data: {
        workspaceId,
        organizationId,
        slug: b.slug,
        name: b.name,
        description: b.description,
        category: b.category,
        isBuiltin: true,
        enabled: true,
        currentVersion: 1,
        createdById: userId,
        versions: {
          create: {
            version: 1,
            systemInstruction: b.spec.systemInstruction,
            defaultProvider: b.spec.defaultProvider,
            defaultModel: b.spec.defaultModel,
            allowedProvidersJson: [...b.spec.allowedProviders],
            allowedToolsJson: [...b.spec.allowedTools],
            allowedMcpServersJson: [...b.spec.allowedMcpServers],
            riskCeiling: b.spec.riskCeiling,
            maxSteps: b.spec.maxSteps,
            maxToolCalls: b.spec.maxToolCalls,
            maxInputTokens: b.spec.maxInputTokens,
            maxOutputTokens: b.spec.maxOutputTokens,
            maxCostPicoUsd: b.spec.maxCostPicoUsd,
            maxRuntimeMs: b.spec.maxRuntimeMs,
            contextConfigJson: b.spec.contextConfig as object,
            createdById: userId,
          },
        },
      },
    });
  }
};

export const createAgentProfilesRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
}): Router => {
  const { prisma, authenticate } = params;
  const router = Router();
  router.use(authenticate);

  router.get("/agent-profiles", async (req, res) => {
    const rawWs = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "";
    if (!z.string().uuid().safeParse(rawWs).success) {
      throw appError("VALIDATION_ERROR", "Valid workspaceId query parameter is required.", 400);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, rawWs);
    assertPermission(access.permissions, "profile:read");

    await ensureBuiltinProfilesForWorkspace(
      prisma,
      access.workspaceId,
      access.organizationId,
      req.principal!.userId,
    );

    const profiles = await prisma.agentProfile.findMany({
      where: { workspaceId: access.workspaceId },
      include: { versions: { orderBy: { version: "desc" } } },
      orderBy: [{ isBuiltin: "desc" }, { name: "asc" }],
    });

    res.status(200).json({ profiles: profiles.map(serializeProfile) });
  });

  router.post("/agent-profiles", async (req, res) => {
    const input = createProfileSchema.parse(req.body);
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, input.workspaceId);
    assertPermission(access.permissions, "profile:manage");

    const created = await prisma.agentProfile.create({
      data: {
        workspaceId: access.workspaceId,
        organizationId: access.organizationId,
        slug: input.slug,
        name: input.name,
        description: input.description,
        category: input.category,
        isBuiltin: false,
        enabled: true,
        currentVersion: 1,
        createdById: req.principal!.userId,
        versions: {
          create: {
            version: 1,
            systemInstruction: input.systemInstruction,
            defaultProvider: input.defaultProvider ?? null,
            defaultModel: input.defaultModel ?? null,
            allowedProvidersJson: input.allowedProviders,
            allowedToolsJson: input.allowedTools,
            allowedMcpServersJson: input.allowedMcpServers,
            riskCeiling: input.riskCeiling,
            maxSteps: input.maxSteps,
            maxToolCalls: input.maxToolCalls,
            maxInputTokens: input.maxInputTokens,
            maxOutputTokens: input.maxOutputTokens,
            maxCostPicoUsd: BigInt(input.maxCostPicoUsd),
            maxRuntimeMs: input.maxRuntimeMs,
            contextConfigJson: {
              includeProjectInstructions: true,
              includeProjectMemory: true,
              maxMemoryItems: 8,
              maxDocumentChunks: 8,
            },
            createdById: req.principal!.userId,
          },
        },
      },
      include: { versions: { orderBy: { version: "desc" } } },
    });

    res.status(201).json({ profile: serializeProfile(created) });
  });

  router.get("/agent-profiles/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const profile = await prisma.agentProfile.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" } } },
    });
    if (!profile) throw appError("NOT_FOUND", "Agent profile not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, profile.workspaceId);
    assertPermission(access.permissions, "profile:read");

    res.status(200).json({ profile: serializeProfile(profile) });
  });

  router.patch("/agent-profiles/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const input = updateProfileSchema.parse(req.body);
    const profile = await prisma.agentProfile.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: "desc" } } },
    });
    if (!profile) throw appError("NOT_FOUND", "Agent profile not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, profile.workspaceId);
    assertPermission(access.permissions, "profile:manage");

    if (input.restoreVersion !== undefined) {
      const target = profile.versions.find((v) => v.version === input.restoreVersion);
      if (!target) throw appError("NOT_FOUND", `Version ${input.restoreVersion} not found.`, 404);
      const updated = await prisma.agentProfile.update({
        where: { id: profile.id },
        data: { currentVersion: target.version },
        include: { versions: { orderBy: { version: "desc" } } },
      });
      res.status(200).json({ profile: serializeProfile(updated) });
      return;
    }

    const latest = profile.versions[0]!;
    const hasSpecChange =
      input.systemInstruction !== undefined ||
      input.allowedTools !== undefined ||
      input.allowedMcpServers !== undefined ||
      input.riskCeiling !== undefined ||
      input.maxSteps !== undefined ||
      input.maxToolCalls !== undefined;

    const nextVersion = hasSpecChange ? profile.currentVersion + 1 : profile.currentVersion;
    const updated = await prisma.agentProfile.update({
      where: { id: profile.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        currentVersion: nextVersion,
        ...(hasSpecChange
          ? {
              versions: {
                create: {
                  version: nextVersion,
                  systemInstruction: input.systemInstruction ?? latest.systemInstruction,
                  defaultProvider: latest.defaultProvider,
                  defaultModel: latest.defaultModel,
                  allowedProvidersJson: latest.allowedProvidersJson as object,
                  allowedToolsJson: input.allowedTools ?? (latest.allowedToolsJson as object),
                  allowedMcpServersJson: input.allowedMcpServers ?? (latest.allowedMcpServersJson as object),
                  riskCeiling: input.riskCeiling ?? latest.riskCeiling,
                  maxSteps: input.maxSteps ?? latest.maxSteps,
                  maxToolCalls: input.maxToolCalls ?? latest.maxToolCalls,
                  maxInputTokens: latest.maxInputTokens,
                  maxOutputTokens: latest.maxOutputTokens,
                  maxCostPicoUsd: latest.maxCostPicoUsd,
                  maxRuntimeMs: latest.maxRuntimeMs,
                  contextConfigJson: latest.contextConfigJson as object,
                  createdById: req.principal!.userId,
                },
              },
            }
          : {}),
      },
      include: { versions: { orderBy: { version: "desc" } } },
    });

    res.status(200).json({ profile: serializeProfile(updated) });
  });

  router.delete("/agent-profiles/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const profile = await prisma.agentProfile.findUnique({ where: { id } });
    if (!profile) throw appError("NOT_FOUND", "Agent profile not found.", 404);

    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, profile.workspaceId);
    assertPermission(access.permissions, "profile:manage");

    if (profile.isBuiltin) {
      await prisma.agentProfile.update({ where: { id }, data: { enabled: false } });
      res.status(200).json({ disabled: true, deleted: false });
      return;
    }

    await prisma.agentProfile.delete({ where: { id } });
    res.status(200).json({ deleted: true });
  });

  return router;
};
