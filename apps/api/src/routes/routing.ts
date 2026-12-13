import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { ProviderSlug } from "@nexvision/providers";
import type { CircuitBreakerStore, ModelRegistry, OrganizationModelPolicy } from "@nexvision/routing";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";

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
}): Router => {
  const { prisma, authenticate, registry, circuitBreaker } = params;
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

  return router;
};
