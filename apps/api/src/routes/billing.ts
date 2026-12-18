import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { requireOrganizationPermission } from "../middleware/authorize.js";
import type { BillingService } from "../billing/billingService.js";

const planIdSchema = z.object({ planId: z.string().uuid() });
const orgIdSchema = z.object({ orgId: z.string().uuid() });
const invoiceParamsSchema = z.object({ orgId: z.string().uuid(), invoiceId: z.string().uuid() });
const paymentParamsSchema = z.object({ orgId: z.string().uuid(), paymentId: z.string().uuid() });
const providerParamSchema = z.object({ provider: z.string().trim().min(1).max(64) });

const checkoutSchema = z.object({
  planId: z.string().uuid(),
  interval: z.enum(["MONTHLY", "ANNUAL"]).default("MONTHLY"),
  startTrial: z.boolean().optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
});

const cancelSchema = z.object({
  immediate: z.boolean().optional(),
});

const refundSchema = z.object({
  amountMinor: z.string().regex(/^\d+$/),
  reason: z.string().trim().min(3).max(300),
});

export const createBillingWebhookRouter = (params: {
  readonly billingService: BillingService;
  readonly config: AppConfig;
}): Router => {
  const { billingService, config } = params;
  const router = Router();

  // Signed webhook endpoint (signature & timestamp verified cryptographically inside ingestWebhook)
  router.post("/:provider", async (req, res) => {
    const { provider } = providerParamSchema.parse(req.params);
    const sigHeader =
      typeof req.headers["x-webhook-signature"] === "string"
        ? req.headers["x-webhook-signature"]
        : "";
    const tsHeader =
      typeof req.headers["x-webhook-timestamp"] === "string"
        ? req.headers["x-webhook-timestamp"]
        : undefined;
    const rawReqBody = (req as unknown as { rawBody?: string }).rawBody;
    const rawBody = typeof rawReqBody === "string" ? rawReqBody : JSON.stringify(req.body ?? {});

    const secret =
      config.billingWebhookSecret ??
      (config.nodeEnv !== "production" ? "dev_test_webhook_secret_only" : "");
    if (!secret) {
      throw appError("INTERNAL_ERROR", "BILLING_WEBHOOK_SECRET is not configured.", 500);
    }

    const result = await billingService.ingestWebhook({
      provider,
      rawBody,
      signatureHeader: sigHeader,
      ...(tsHeader !== undefined ? { timestampHeader: tsHeader } : {}),
      webhookSecret: secret,
    });
    res.status(200).json(result);
  });

  return router;
};

export const createBillingRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly billingService: BillingService;
}): Router => {
  const { prisma, authenticate, billingService } = params;
  const router = Router();
  router.use(authenticate);

  // Public-to-authenticated plan catalog
  router.get("/billing/plans", authenticate, async (_req, res) => {
    const plans = await billingService.listPlans();
    res.status(200).json({ plans });
  });

  router.get("/billing/plans/:planId", authenticate, async (req, res) => {
    const { planId } = planIdSchema.parse(req.params);
    const plan = await billingService.getPlan(planId);
    res.status(200).json({ plan });
  });

  router.get(
    "/organizations/:orgId/billing/subscription",
    authenticate,
    requireOrganizationPermission(prisma, "billing:read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const result = await billingService.getOrganizationSubscription(orgId, req.principal!.userId);
      res.status(200).json(result);
    },
  );

  router.get(
    "/organizations/:orgId/billing/entitlements",
    authenticate,
    requireOrganizationPermission(prisma, "org:read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const entitlements = await billingService.resolveOrganizationEntitlements(orgId);
      res.status(200).json({ entitlements });
    },
  );

  router.post(
    "/organizations/:orgId/billing/checkout",
    authenticate,
    requireOrganizationPermission(prisma, "billing:manage"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const input = checkoutSchema.parse(req.body);
      const result = await billingService.initiateCheckoutOrActivate({
        organizationId: orgId,
        planId: input.planId,
        interval: input.interval,
        ...(input.startTrial !== undefined ? { startTrial: input.startTrial } : {}),
        ...(input.successUrl ? { successUrl: input.successUrl } : {}),
        ...(input.cancelUrl ? { cancelUrl: input.cancelUrl } : {}),
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(201).json(result);
    },
  );

  router.post(
    "/organizations/:orgId/billing/change-plan",
    authenticate,
    requireOrganizationPermission(prisma, "billing:manage"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const input = checkoutSchema.parse(req.body);
      const result = await billingService.changePlan({
        organizationId: orgId,
        planId: input.planId,
        interval: input.interval,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json(result);
    },
  );

  router.post(
    "/organizations/:orgId/billing/cancel",
    authenticate,
    requireOrganizationPermission(prisma, "billing:manage"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const input = cancelSchema.parse(req.body ?? {});
      const result = await billingService.cancelSubscription({
        organizationId: orgId,
        ...(input.immediate !== undefined ? { immediate: input.immediate } : {}),
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json(result);
    },
  );

  router.post(
    "/organizations/:orgId/billing/reactivate",
    authenticate,
    requireOrganizationPermission(prisma, "billing:manage"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const result = await billingService.reactivateSubscription({
        organizationId: orgId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json(result);
    },
  );

  router.get(
    "/organizations/:orgId/billing/invoices",
    authenticate,
    requireOrganizationPermission(prisma, "billing:read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const invoices = await billingService.listInvoices(orgId, req.principal!.userId);
      res.status(200).json({ invoices });
    },
  );

  router.get(
    "/organizations/:orgId/billing/invoices/:invoiceId",
    authenticate,
    requireOrganizationPermission(prisma, "billing:read"),
    async (req, res) => {
      const { orgId, invoiceId } = invoiceParamsSchema.parse(req.params);
      const invoice = await billingService.getInvoice(orgId, invoiceId, req.principal!.userId);
      res.status(200).json({ invoice });
    },
  );

  router.get(
    "/organizations/:orgId/billing/payments",
    authenticate,
    requireOrganizationPermission(prisma, "billing:read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const payments = await billingService.listPayments(orgId, req.principal!.userId);
      res.status(200).json({ payments });
    },
  );

  router.post(
    "/organizations/:orgId/billing/payments/:paymentId/refund",
    authenticate,
    requireOrganizationPermission(prisma, "billing:manage"),
    async (req, res) => {
      const { orgId, paymentId } = paymentParamsSchema.parse(req.params);
      const input = refundSchema.parse(req.body);
      const result = await billingService.processRefund({
        organizationId: orgId,
        paymentId,
        amountMinor: BigInt(input.amountMinor),
        reason: input.reason,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(201).json(result);
    },
  );

  router.post(
    "/organizations/:orgId/billing/reconcile",
    authenticate,
    requireOrganizationPermission(prisma, "billing:read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const report = await billingService.reconcileOrganization(orgId, req.principal!.userId);
      res.status(200).json({ report });
    },
  );

  router.get(
    "/organizations/:orgId/billing/summary",
    authenticate,
    requireOrganizationPermission(prisma, "billing:read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const [subData, invoices, payments] = await Promise.all([
        billingService.getOrganizationSubscription(orgId, req.principal!.userId),
        billingService.listInvoices(orgId, req.principal!.userId),
        billingService.listPayments(orgId, req.principal!.userId),
      ]);
      res.status(200).json({
        ...subData,
        invoiceCount: invoices.length,
        paymentCount: payments.length,
      });
    },
  );

  return router;
};
