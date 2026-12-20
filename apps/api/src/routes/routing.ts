import { Router, type RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { ProviderSlug } from "@nexvision/providers";
import type { CircuitBreakerStore, ModelRegistry, OrganizationModelPolicy } from "@nexvision/routing";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import {
  requireOrganizationPermission,
  requireWorkspacePermission,
} from "../middleware/authorize.js";
import type { RoutingIntelligenceService } from "../routing/routingIntelligenceService.js";

const routingModeEnum = z.enum([
  "COST_OPTIMIZED",
  "BALANCED",
  "QUALITY_FIRST",
  "LOW_LATENCY",
  "USER_SELECTED",
]);

const providerEnum = z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]);

const orgRoutingPolicySchema = z.object({
  defaultMode: routingModeEnum.optional(),
  allowedProviders: z.array(providerEnum).optional(),
  blockedProviders: z.array(providerEnum).optional(),
  allowedModels: z.array(z.string().trim().min(1).max(200)).optional(),
  blockedModels: z.array(z.string().trim().min(1).max(200)).optional(),
  preferredProvider: providerEnum.nullable().optional(),
  preferredModel: z.string().trim().min(1).max(160).nullable().optional(),
  allowUserOverride: z.boolean().optional(),
  allowFallback: z.boolean().optional(),
  allowCloudFallback: z.boolean().optional(),
  allowAggregatorFallback: z.boolean().optional(),
  requireKnownCost: z.boolean().optional(),
  maxEstimatedCostMinor: z.string().regex(/^\d+$/).nullable().optional(),
  maxContextTokens: z.number().int().min(1024).max(4_000_000).nullable().optional(),
  dataResidency: z.string().trim().max(64).nullable().optional(),
});

const userRoutingPrefSchema = z.object({
  preferredProvider: providerEnum.nullable().optional(),
  preferredModel: z.string().trim().min(1).max(160).nullable().optional(),
  defaultMode: routingModeEnum.optional(),
  pinModel: z.boolean().optional(),
  responseStyle: z.string().trim().max(64).nullable().optional(),
});

const evaluateRoutingSchema = z.object({
  promptHint: z.string().trim().max(4000).optional(),
  requiresTools: z.boolean().optional(),
  requiresStructuredOutput: z.boolean().optional(),
  requiresReasoning: z.boolean().optional(),
  hasImages: z.boolean().optional(),
  expectedOutputTokens: z.number().int().min(64).max(65536).optional(),
  requestMode: routingModeEnum.optional(),
});

const preferenceSchema = z.object({
  mode: z.enum(["MANUAL", "AUTO"]).default("MANUAL"),
  preferredProvider: z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]).nullable().optional(),
  preferredModel: z.string().trim().min(1).max(200).nullable().optional(),
  strategy: z.enum(["balanced", "cost", "latency"]).default("balanced"),
  fallbackPolicy: z.record(z.string(), z.unknown()).nullable().optional(),
  orgPolicy: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const createRoutingRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly registry: ModelRegistry;
  readonly circuitBreaker: CircuitBreakerStore;
  readonly routingIntelligence?: RoutingIntelligenceService;
}): Router => {
  const { prisma, authenticate, registry, circuitBreaker, routingIntelligence } = params;
  const router = Router();

  router.use(authenticate);

  router.get(
    "/workspaces/:workspaceId/models",
    requireWorkspacePermission(prisma, "workspace:read"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const [credentials, pref] = await Promise.all([
        prisma.providerCredential.findMany({
          where: { workspaceId, isEnabled: true },
          include: { provider: true },
        }),
        prisma.modelPreference.findFirst({
          where: { workspaceId, OR: [{ userId: req.principal!.userId }, { userId: null }] },
          orderBy: { userId: "desc" },
        }),
      ]);

      const enabledProviders = new Set(credentials.map((c) => c.provider.slug as ProviderSlug));
      const orgPolicy = (pref?.orgPolicyJson as OrganizationModelPolicy | null | undefined) ?? undefined;

      const models = await Promise.all(
        registry.listAll().map(async (entry) => {
          const providerHealthy = await circuitBreaker.canAttemptProvider(entry.provider);
          const modelHealthy = await circuitBreaker.isModelAvailable(entry.provider, entry.modelId);
          const blockedByOrg =
            (orgPolicy?.blockedProviders?.includes(entry.provider) ?? false) ||
            (orgPolicy?.allowedProviders && orgPolicy.allowedProviders.length > 0
              ? !orgPolicy.allowedProviders.includes(entry.provider)
              : false);

          return {
            provider: entry.provider,
            modelId: entry.modelId,
            displayName: entry.displayName,
            capabilities: entry.capabilities,
            privacyClass: entry.privacyClass,
            configuredInWorkspace: enabledProviders.has(entry.provider),
            providerHealthy,
            modelHealthy,
            blockedByOrg,
            pricingMicros: entry.pricingMicros ?? null,
          };
        }),
      );

      res.status(200).json({ models, preference: pref });
    },
  );

  router.put(
    "/workspaces/:workspaceId/model-preferences",
    requireWorkspacePermission(prisma, "workspace:manage"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const userId = req.principal!.userId;
      const input = preferenceSchema.parse(req.body);

      const fallbackVal =
        input.fallbackPolicy === undefined
          ? undefined
          : input.fallbackPolicy === null
            ? Prisma.DbNull
            : (input.fallbackPolicy as Prisma.InputJsonValue);
      const orgPolicyVal =
        input.orgPolicy === undefined
          ? undefined
          : input.orgPolicy === null
            ? Prisma.DbNull
            : (input.orgPolicy as Prisma.InputJsonValue);

      const saved = await prisma.modelPreference.upsert({
        where: { workspaceId_userId: { workspaceId, userId } },
        create: {
          workspaceId,
          userId,
          organizationId: req.workspaceAccess!.organizationId,
          mode: input.mode,
          preferredProvider: input.preferredProvider ?? null,
          preferredModel: input.preferredModel ?? null,
          strategy: input.strategy,
          ...(fallbackVal !== undefined ? { fallbackPolicyJson: fallbackVal } : {}),
          ...(orgPolicyVal !== undefined ? { orgPolicyJson: orgPolicyVal } : {}),
        },
        update: {
          mode: input.mode,
          preferredProvider: input.preferredProvider ?? null,
          preferredModel: input.preferredModel ?? null,
          strategy: input.strategy,
          ...(fallbackVal !== undefined ? { fallbackPolicyJson: fallbackVal } : {}),
          ...(orgPolicyVal !== undefined ? { orgPolicyJson: orgPolicyVal } : {}),
        },
      });

      res.status(200).json({ preference: saved });
    },
  );

  router.get("/models", async (_req, res) => {
    const capabilities = routingIntelligence
      ? await routingIntelligence.listNormalizedCapabilities()
      : [];
    res.status(200).json({ models: capabilities });
  });

  router.get("/models/capabilities", async (_req, res) => {
    const capabilities = routingIntelligence
      ? await routingIntelligence.listNormalizedCapabilities()
      : [];
    res.status(200).json({ capabilities });
  });

  router.get("/models/:modelId", async (req, res) => {
    const modelId = req.params.modelId;
    const capabilities = routingIntelligence
      ? await routingIntelligence.listNormalizedCapabilities()
      : [];
    const match = capabilities.find((c) => c.modelId === modelId || `${c.provider}:${c.modelId}` === modelId);
    if (!match) {
      throw appError("NOT_FOUND", `Model '${modelId}' not found in capability registry.`, 404);
    }
    res.status(200).json({ model: match });
  });

  router.get("/providers/health", async (_req, res) => {
    const providers = routingIntelligence ? await routingIntelligence.getProvidersHealth() : [];
    res.status(200).json({ providers });
  });

  router.get(
    "/organizations/:orgId/routing/policy",
    requireOrganizationPermission(prisma, "org:read"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const policy = routingIntelligence
        ? await routingIntelligence.getOrganizationRoutingPolicy(orgId)
        : null;
      res.status(200).json({ organizationId: orgId, policy });
    },
  );

  router.patch(
    "/organizations/:orgId/routing/policy",
    requireOrganizationPermission(prisma, "org:manage"),
    async (req, res) => {
      if (!routingIntelligence) {
        throw appError("INTERNAL_ERROR", "Routing intelligence service unavailable.", 500);
      }
      const orgId = req.organizationAccess!.organizationId;
      const input = orgRoutingPolicySchema.parse(req.body);
      const policy = await routingIntelligence.updateOrganizationRoutingPolicy(
        orgId,
        req.principal!.userId,
        input,
      );
      await prisma.auditLog.create({
        data: {
          organizationId: orgId,
          actorUserId: req.principal!.userId,
          action: "routing.policy.updated",
          resourceType: "organization_routing_policy",
          resourceId: orgId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { policyVersion: policy?.policyVersion ?? "2026-12-v1" },
        },
      });
      res.status(200).json({ policy });
    },
  );

  router.get(
    "/organizations/:orgId/routing/analytics",
    requireOrganizationPermission(prisma, "usage:read"),
    async (req, res) => {
      if (!routingIntelligence) {
        throw appError("INTERNAL_ERROR", "Routing intelligence service unavailable.", 500);
      }
      const orgId = req.organizationAccess!.organizationId;
      const fromRaw = typeof req.query.from === "string" ? new Date(req.query.from) : undefined;
      const toRaw = typeof req.query.to === "string" ? new Date(req.query.to) : undefined;
      const analytics = await routingIntelligence.getOrganizationRoutingAnalytics(orgId, {
        ...(fromRaw && !Number.isNaN(fromRaw.getTime()) ? { from: fromRaw } : {}),
        ...(toRaw && !Number.isNaN(toRaw.getTime()) ? { to: toRaw } : {}),
      });
      res.status(200).json(analytics);
    },
  );

  router.get("/users/me/routing/preferences", async (req, res) => {
    const preference = routingIntelligence
      ? await routingIntelligence.getUserRoutingPreference(req.principal!.userId)
      : null;
    res.status(200).json({ preference });
  });

  router.patch("/users/me/routing/preferences", async (req, res) => {
    if (!routingIntelligence) {
      throw appError("INTERNAL_ERROR", "Routing intelligence service unavailable.", 500);
    }
    const input = userRoutingPrefSchema.parse(req.body);
    const preference = await routingIntelligence.updateUserRoutingPreference(
      req.principal!.userId,
      input,
    );
    res.status(200).json({ preference });
  });

  router.post(
    "/workspaces/:workspaceId/routing/evaluate",
    requireWorkspacePermission(prisma, "workspace:read"),
    async (req, res) => {
      if (!routingIntelligence) {
        throw appError("INTERNAL_ERROR", "Routing intelligence service unavailable.", 500);
      }
      const workspaceId = req.workspaceAccess!.workspaceId;
      const input = evaluateRoutingSchema.parse(req.body);
      const credentials = await prisma.providerCredential.findMany({
        where: { workspaceId, isEnabled: true },
        include: { provider: true },
      });
      const availableCandidates = credentials.flatMap((c) =>
        registry
          .listAll()
          .filter((m) => m.provider === (c.provider.slug as ProviderSlug))
          .map((m) => ({
            provider: m.provider,
            modelId: m.modelId,
            credentialId: c.id,
          })),
      );
      const decision = await routingIntelligence.evaluateAndLogDecision({
        organizationId: req.workspaceAccess!.organizationId,
        workspaceId,
        userId: req.principal!.userId,
        requestId: req.correlationId || randomUUID(),
        availableCandidates,
        taskInput: {
          ...(input.promptHint !== undefined ? { promptHint: input.promptHint } : {}),
          ...(input.requiresTools !== undefined ? { requiresTools: input.requiresTools } : {}),
          ...(input.requiresStructuredOutput !== undefined
            ? { requiresStructuredOutput: input.requiresStructuredOutput }
            : {}),
          ...(input.requiresReasoning !== undefined
            ? { requiresReasoning: input.requiresReasoning }
            : {}),
          ...(input.hasImages !== undefined ? { hasImages: input.hasImages } : {}),
        },
        contextInput: {
          userInput: input.promptHint ?? "",
          ...(input.expectedOutputTokens !== undefined
            ? { expectedOutputTokens: input.expectedOutputTokens }
            : {}),
        },
        ...(input.requestMode !== undefined ? { requestMode: input.requestMode } : {}),
      });
      res.status(200).json({
        decision: {
          decisionId: decision.decisionId,
          taskCategory: decision.taskCategory,
          selected: {
            provider: decision.selected.candidate.provider,
            modelId: decision.selected.candidate.modelId,
            estimatedCostPicoUsd: decision.selected.estimatedCostPicoUsd.toString(),
            estimatedCostMinor: decision.selected.estimatedCostMinor.toString(),
            pricingVersion: decision.selected.pricingVersion,
            healthState: decision.selected.healthState,
            score: decision.selected.score,
          },
          fallbackCount: decision.fallbackCandidates.length,
          rejectedCandidates: decision.rejectedCandidates,
          estimatedInputTokens: decision.estimatedInputTokens,
          estimatedOutputTokens: decision.estimatedOutputTokens,
          policyVersion: decision.policyVersion,
          selectionReason: decision.selectionReason,
        },
      });
    },
  );

  return router;
};
