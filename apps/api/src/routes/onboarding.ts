import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { BillingService } from "../billing/billingService.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import type { OnboardingService, OnboardingStepId } from "../onboarding/onboardingService.js";
import { SafeTtlCache } from "../resilience/safeCache.js";

const stepIdSchema = z.enum([
  "account_security",
  "organization_setup",
  "workspace_setup",
  "plan_review",
  "provider_setup",
  "first_interaction",
  "team_invitations",
  "feature_tour",
]);

export const createOnboardingRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly onboardingService: OnboardingService;
  readonly billingService: BillingService;
}): Router => {
  const { prisma, authenticate, onboardingService, billingService } = params;
  const planCatalogCache = new SafeTtlCache<Awaited<ReturnType<BillingService["listPlans"]>>>({
    maxEntries: 8,
    defaultTtlMs: 60_000,
  });
  const router = Router();
  router.use(authenticate);

  router.get("/status", async (req, res) => {
    const state = await onboardingService.getOnboardingState(req.principal!.userId);
    res.status(200).json(state);
  });

  router.get("/steps", async (req, res) => {
    const state = await onboardingService.getOnboardingState(req.principal!.userId);
    res.status(200).json({ steps: state.steps, currentStep: state.progress.currentStep });
  });

  router.get("/checklist", async (req, res) => {
    const state = await onboardingService.getOnboardingState(req.principal!.userId);
    res.status(200).json({
      status: state.progress.status,
      completedSteps: state.progress.completedSteps,
      skippedSteps: state.progress.skippedSteps,
      steps: state.steps,
      domainSignals: state.domainSignals,
    });
  });

  router.post("/start", async (req, res) => {
    const input = z
      .object({ journeyType: z.enum(["INDIVIDUAL", "TEAM", "ENTERPRISE"]).optional() })
      .parse(req.body ?? {});
    const state = await onboardingService.startOnboarding(req.principal!.userId, {
      ...(input.journeyType ? { journeyType: input.journeyType } : {}),
    });
    res.status(200).json(state);
  });

  router.post("/steps/:stepId/complete", async (req, res) => {
    const stepId = stepIdSchema.parse(req.params.stepId) as OnboardingStepId;
    const state = await onboardingService.completeStep(req.principal!.userId, stepId);
    res.status(200).json(state);
  });

  router.post("/steps/:stepId/skip", async (req, res) => {
    const stepId = stepIdSchema.parse(req.params.stepId) as OnboardingStepId;
    const state = await onboardingService.skipStep(req.principal!.userId, stepId);
    res.status(200).json(state);
  });

  router.post("/organization", async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(2).max(120),
        industry: z.string().trim().max(80).optional(),
        companySize: z.string().trim().max(40).optional(),
        country: z.string().trim().max(80).optional(),
        intendedUsage: z.string().trim().max(120).optional(),
        idempotencyKey: z.string().trim().max(128).optional(),
      })
      .parse(req.body);

    const out = await onboardingService.createOnboardingOrganization({
      userId: req.principal!.userId,
      name: input.name,
      industry: input.industry,
      companySize: input.companySize,
      country: input.country,
      intendedUsage: input.intendedUsage,
      idempotencyKey: input.idempotencyKey,
      correlationId: req.correlationId,
      ipAddress: req.ip || "unknown",
    });
    res.status(out.deduplicated ? 200 : 201).json(out);
  });

  router.post("/workspace", async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(1).max(120),
        organizationId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const out = await onboardingService.createOnboardingWorkspace({
      userId: req.principal!.userId,
      name: input.name,
      organizationId: input.organizationId,
      correlationId: req.correlationId,
      ipAddress: req.ip || "unknown",
    });
    res.status(201).json(out);
  });

  router.get("/plans", async (_req, res) => {
    const plans = await planCatalogCache.getOrSet("public:plans", () => billingService.listPlans());
    res.status(200).json({ plans });
  });

  router.get("/providers", async (req, res) => {
    const state = await onboardingService.getOnboardingState(req.principal!.userId);
    res.status(200).json({ configuredProviders: state.configuredProviders });
  });

  router.post(
    "/workspaces/:workspaceId/providers/:credentialId/test",
    requireWorkspacePermission(prisma, "provider:read"),
    async (req, res) => {
      const { credentialId } = z.object({ credentialId: z.string().uuid() }).parse(req.params);
      const result = await onboardingService.testWorkspaceProviderConnection({
        workspaceId: req.workspaceAccess!.workspaceId,
        credentialId,
        userId: req.principal!.userId,
      });
      res.status(result.ok ? 200 : 422).json(result);
    },
  );

  router.post("/first-interaction/complete", async (req, res) => {
    const state = await onboardingService.completeStep(req.principal!.userId, "first_interaction");
    res.status(200).json(state);
  });

  router.post("/complete", async (req, res) => {
    const state = await onboardingService.getOnboardingState(req.principal!.userId);
    if (state.progress.status !== "COMPLETED") {
      throw appError(
        "CONFLICT",
        "Mandatory onboarding steps (account_security, workspace_setup, provider_setup, first_interaction) must be verified before completion.",
        409,
      );
    }
    res.status(200).json(state);
  });

  return router;
};
