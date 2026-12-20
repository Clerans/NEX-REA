import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import type { ProviderVaultService } from "../vault/providerVaultService.js";
import { SafeTtlCache } from "../resilience/safeCache.js";

const createCredentialSchema = z.object({
  providerSlug: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(120),
  apiKey: z.string().min(1).max(4096).optional(),
  baseUrl: z.string().trim().max(1024).optional(),
});

const credentialParamsSchema = z.object({
  workspaceId: z.string().uuid(),
  credentialId: z.string().uuid(),
});

export const createProvidersRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly vaultService: ProviderVaultService;
}): Router => {
  const { prisma, authenticate, vaultService } = params;
  const registryCache = new SafeTtlCache<Awaited<ReturnType<ProviderVaultService["listRegistry"]>>>({
    maxEntries: 4,
    defaultTtlMs: 60_000,
  });
  const router = Router();

  router.use(authenticate);

  router.get("/providers/registry", async (_req, res) => {
    const providers = await registryCache.getOrSet("public:providers:registry", () =>
      vaultService.listRegistry(),
    );
    res.status(200).json({ providers });
  });

  router.get(
    "/workspaces/:workspaceId/providers",
    requireWorkspacePermission(prisma, "provider:read"),
    async (req, res) => {
      const credentials = await vaultService.listWorkspaceCredentials(req.workspaceAccess!.workspaceId);
      res.status(200).json({ credentials });
    },
  );

  router.post(
    "/workspaces/:workspaceId/providers",
    requireWorkspacePermission(prisma, "provider:write"),
    async (req, res) => {
      const input = createCredentialSchema.parse(req.body);
      const credential = await vaultService.createCredential({
        workspaceId: req.workspaceAccess!.workspaceId,
        organizationId: req.workspaceAccess!.organizationId,
        actorUserId: req.principal!.userId,
        providerSlug: input.providerSlug,
        label: input.label,
        ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
      });
      res.status(201).json({ credential });
    },
  );

  router.delete(
    "/workspaces/:workspaceId/providers/:credentialId",
    requireWorkspacePermission(prisma, "provider:delete"),
    async (req, res) => {
      const { credentialId } = credentialParamsSchema.parse(req.params);
      await vaultService.deleteCredential({
        workspaceId: req.workspaceAccess!.workspaceId,
        organizationId: req.workspaceAccess!.organizationId,
        credentialId,
        actorUserId: req.principal!.userId,
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
      });
      res.status(204).send();
    },
  );

  return router;
};
