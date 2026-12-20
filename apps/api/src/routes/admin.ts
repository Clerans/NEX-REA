import { Router, type RequestHandler } from "express";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { evaluatePlatformSlos } from "@nexvision/observability";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { PlatformTelemetry } from "../observability/telemetry.js";
import {
  PlatformGovernanceService,
  requirePlatformPermission,
  resolvePlatformAccess,
} from "../admin/platformRbac.js";
import { WORKER_HEARTBEAT_KEY, type DocumentJobPayload } from "../documents/documentQueue.js";
import type { TenancyService } from "../tenancy/tenancyService.js";
import type { BillingService } from "../billing/billingService.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";
import type { RoutingIntelligenceService } from "../routing/routingIntelligenceService.js";
import type { OnboardingService } from "../onboarding/onboardingService.js";

const serializeBigInts = <T>(val: T): T =>
  JSON.parse(
    JSON.stringify(val, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  ) as T;

const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(160).optional(),
});

const uuidSchema = z.object({ id: z.string().uuid() });
const orgIdSchema = z.object({ orgId: z.string().uuid() });
const userIdSchema = z.object({ userId: z.string().uuid() });

export const createAdminRouter = (params: {
  readonly prisma: PrismaClient;
  readonly redis: Redis;
  readonly authenticate: RequestHandler;
  readonly tenancyService: TenancyService;
  readonly billingService: BillingService;
  readonly usageQuotaService: UsageQuotaService;
  readonly routingIntelligence: RoutingIntelligenceService;
  readonly documentQueue: Queue<DocumentJobPayload>;
  readonly telemetry?: PlatformTelemetry;
  readonly onboardingService?: OnboardingService;
}): Router => {
  const {
    prisma,
    redis,
    authenticate,
    tenancyService,
    billingService,
    usageQuotaService,
    routingIntelligence,
    documentQueue,
    telemetry,
    onboardingService,
  } = params;

  const governance = new PlatformGovernanceService(prisma);
  const router = Router();
  router.use(authenticate);

  const metaFromReq = (req: {
    readonly correlationId: string;
    readonly ip?: string | undefined;
  }) => ({
    correlationId: req.correlationId,
    ipAddress: req.ip || "unknown",
  });

  // 1. Platform Operator Identity & Permissions
  router.get("/me", async (req, res) => {
    const access = await resolvePlatformAccess(
      prisma,
      req.principal!.userId,
      req.principal!.sessionId,
    );
    res.status(200).json({
      userId: access.userId,
      roleKey: access.roleKey,
      permissions: Array.from(access.permissions),
    });
  });

  // 2. Platform Dashboard Overview (Real Server-Side Aggregations)
  router.get(
    "/dashboard",
    requirePlatformPermission(prisma, "platform.dashboard.read"),
    async (_req, res) => {
      const [
        totalUsers,
        activeOrganizations,
        totalWorkspaces,
        subCounts,
        usageAgg,
        activeAgentRuns,
        failedWorkflows,
        recentSecurityEvents,
        providerHealth,
        jobCounts,
        workerHeartbeat,
      ] = await Promise.all([
        prisma.user.count(),
        prisma.organization.count({ where: { status: "ACTIVE" } }),
        prisma.workspace.count(),
        prisma.subscription.groupBy({
          by: ["status"],
          _count: { id: true },
        }),
        prisma.usageEvent.aggregate({
          where: { isBillable: true },
          _sum: {
            inputTokens: true,
            outputTokens: true,
            estimatedCostPicoUsd: true,
          },
          _count: { id: true },
        }),
        prisma.agentRun.count({ where: { status: { in: ["RUNNING", "DELEGATING"] } } }),
        prisma.workflowExecution.count({ where: { status: "FAILED" } }),
        prisma.loginSecurityEvent.count({
          where: {
            outcome: { in: ["FAILURE", "BLOCKED"] },
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
          },
        }),
        routingIntelligence.getProvidersHealth(),
        documentQueue.getJobCounts("waiting", "active", "completed", "failed", "delayed"),
        redis.get(WORKER_HEARTBEAT_KEY),
      ]);

      const subMap = new Map(subCounts.map((s) => [s.status, s._count.id]));
      res.status(200).json(
        serializeBigInts({
          users: { total: totalUsers },
          organizations: { active: activeOrganizations },
          workspaces: { total: totalWorkspaces },
          subscriptions: {
            active: subMap.get("ACTIVE") ?? 0,
            trialing: subMap.get("TRIALING") ?? 0,
            pastDue: subMap.get("PAST_DUE") ?? 0,
          },
          usage: {
            billableEvents: usageAgg._count.id,
            totalTokens: (usageAgg._sum.inputTokens ?? 0) + (usageAgg._sum.outputTokens ?? 0),
            estimatedCostPicoUsd: usageAgg._sum.estimatedCostPicoUsd ?? 0n,
          },
          operations: {
            activeAgentRuns,
            failedWorkflows,
            securityAlerts24h: recentSecurityEvents,
            workerHeartbeat: workerHeartbeat ?? null,
            queues: [{ name: documentQueue.name, counts: jobCounts }],
          },
          providerHealth,
        }),
      );
    },
  );

  // 3. Organization Administration
  router.get(
    "/organizations",
    requirePlatformPermission(prisma, "platform.organizations.read"),
    async (req, res) => {
      const { limit, offset, search } = paginationSchema.parse(req.query);
      const statusFilter =
        typeof req.query.status === "string" &&
        (req.query.status === "ACTIVE" || req.query.status === "SUSPENDED")
          ? req.query.status
          : undefined;

      const where: Prisma.OrganizationWhereInput = {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: "insensitive" } },
                { slug: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      };

      const [organizations, total] = await Promise.all([
        prisma.organization.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: offset,
          include: {
            _count: { select: { memberships: true, workspaces: true } },
            subscriptions: {
              orderBy: { updatedAt: "desc" },
              take: 1,
              include: { plan: { select: { tier: true, name: true } } },
            },
          },
        }),
        prisma.organization.count({ where }),
      ]);

      res.status(200).json({ organizations, total, limit, offset });
    },
  );

  router.get(
    "/organizations/:orgId",
    requirePlatformPermission(prisma, "platform.organizations.read"),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const org = await prisma.organization.findUnique({
        where: { id: orgId },
        include: {
          memberships: {
            include: {
              user: { select: { id: true, email: true, displayName: true, isActive: true } },
              role: { select: { key: true, name: true } },
            },
          },
          workspaces: {
            select: { id: true, name: true, slug: true, status: true, type: true, createdAt: true },
          },
          securityPolicy: true,
        },
      });
      if (!org) throw appError("NOT_FOUND", "Organization not found.", 404);

      const [usageSummary, securityEvents] = await Promise.all([
        usageQuotaService.getOrganizationUsageSummary(orgId),
        prisma.loginSecurityEvent.findMany({
          where: { organizationId: orgId },
          orderBy: { createdAt: "desc" },
          take: 20,
        }),
      ]);

      res.status(200).json({ organization: org, usageSummary, securityEvents });
    },
  );

  router.post(
    "/organizations/:orgId/suspend",
    requirePlatformPermission(prisma, "platform.organizations.manage", { requireStepUp: true }),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
      const organization = await tenancyService.suspendOrganization({
        organizationId: orgId,
        reason,
        platformAuthorized: true,
        audit: {
          actorUserId: req.principal!.userId,
          ...metaFromReq(req),
        },
      });
      res.status(200).json({ organization });
    },
  );

  router.post(
    "/organizations/:orgId/reactivate",
    requirePlatformPermission(prisma, "platform.organizations.manage", { requireStepUp: true }),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
      const organization = await tenancyService.reactivateOrganization({
        organizationId: orgId,
        platformAuthorized: true,
        audit: {
          actorUserId: req.principal!.userId,
          ...metaFromReq(req),
        },
      });
      res.status(200).json({ organization });
    },
  );

  // 4. Platform User Administration (Strict Secret Exclusion)
  router.get(
    "/users",
    requirePlatformPermission(prisma, "platform.users.read"),
    async (req, res) => {
      const { limit, offset, search } = paginationSchema.parse(req.query);
      const where: Prisma.UserWhereInput = search
        ? {
            OR: [
              { email: { contains: search, mode: "insensitive" } },
              { displayName: { contains: search, mode: "insensitive" } },
            ],
          }
        : {};

      const [users, total] = await Promise.all([
        prisma.user.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: offset,
          select: {
            id: true,
            email: true,
            displayName: true,
            isActive: true,
            emailVerifiedAt: true,
            lastLoginAt: true,
            createdAt: true,
            mfaConfiguration: { select: { status: true } },
            platformAdminMembership: {
              select: { isActive: true, role: { select: { key: true } } },
            },
          },
        }),
        prisma.user.count({ where }),
      ]);

      res.status(200).json({ users, total, limit, offset });
    },
  );

  router.get(
    "/users/:userId",
    requirePlatformPermission(prisma, "platform.users.read"),
    async (req, res) => {
      const { userId } = userIdSchema.parse(req.params);
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          displayName: true,
          isActive: true,
          emailVerifiedAt: true,
          passwordChangedAt: true,
          lastLoginAt: true,
          createdAt: true,
          mfaConfiguration: { select: { status: true, enrolledAt: true } },
          organizationMemberships: {
            include: {
              organization: { select: { id: true, name: true, slug: true, status: true } },
              role: { select: { key: true, name: true } },
            },
          },
          platformAdminMembership: {
            select: { isActive: true, role: { select: { key: true, name: true } } },
          },
        },
      });
      if (!user) throw appError("NOT_FOUND", "User not found.", 404);

      const [sessions, securityEvents] = await Promise.all([
        prisma.session.findMany({
          where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
          orderBy: { lastUsedAt: "desc" },
          take: 25,
          select: {
            id: true,
            assuranceLevel: true,
            deviceBrowser: true,
            deviceOs: true,
            deviceType: true,
            ipAddress: true,
            createdAt: true,
            lastUsedAt: true,
            expiresAt: true,
          },
        }),
        prisma.loginSecurityEvent.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
          take: 25,
        }),
      ]);

      res.status(200).json({ user, sessions, securityEvents });
    },
  );

  router.post(
    "/users/:userId/suspend",
    requirePlatformPermission(prisma, "platform.users.manage", { requireStepUp: true }),
    async (req, res) => {
      const { userId } = userIdSchema.parse(req.params);
      const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
      if (userId === req.principal!.userId) {
        throw appError("FORBIDDEN", "Cannot suspend your own account.", 403);
      }
      const updated = await prisma.$transaction(async (tx) => {
        const u = await tx.user.update({
          where: { id: userId },
          data: { isActive: false },
          select: { id: true, email: true, isActive: true },
        });
        await tx.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: "admin_suspended_user" },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: req.principal!.userId,
            action: "platform.user_suspended",
            resourceType: "user",
            resourceId: userId,
            ...metaFromReq(req),
            metadataJson: { reason },
          },
        });
        return u;
      });
      res.status(200).json({ user: updated });
    },
  );

  router.post(
    "/users/:userId/reactivate",
    requirePlatformPermission(prisma, "platform.users.manage", { requireStepUp: true }),
    async (req, res) => {
      const { userId } = userIdSchema.parse(req.params);
      const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
      const updated = await prisma.$transaction(async (tx) => {
        const u = await tx.user.update({
          where: { id: userId },
          data: { isActive: true },
          select: { id: true, email: true, isActive: true },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: req.principal!.userId,
            action: "platform.user_reactivated",
            resourceType: "user",
            resourceId: userId,
            ...metaFromReq(req),
            metadataJson: { reason },
          },
        });
        return u;
      });
      res.status(200).json({ user: updated });
    },
  );

  router.post(
    "/users/:userId/revoke-sessions",
    requirePlatformPermission(prisma, "platform.users.manage", { requireStepUp: true }),
    async (req, res) => {
      const { userId } = userIdSchema.parse(req.params);
      const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
      const resCount = await prisma.$transaction(async (tx) => {
        const updated = await tx.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: "admin_revoked_sessions" },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: req.principal!.userId,
            action: "platform.user_sessions_revoked",
            resourceType: "user",
            resourceId: userId,
            ...metaFromReq(req),
            metadataJson: { reason, revokedCount: updated.count },
          },
        });
        return updated.count;
      });
      res.status(200).json({ revokedCount: resCount });
    },
  );

  // 5. Billing Administration
  router.get(
    "/billing",
    requirePlatformPermission(prisma, "platform.billing.read"),
    async (req, res) => {
      const { limit, offset } = paginationSchema.parse(req.query);
      const [plans, subscriptions, invoices] = await Promise.all([
        billingService.listPlans(),
        prisma.subscription.findMany({
          orderBy: { updatedAt: "desc" },
          take: limit,
          skip: offset,
          include: {
            organization: { select: { id: true, name: true, slug: true } },
            plan: { select: { tier: true, name: true } },
          },
        }),
        prisma.invoice.findMany({
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: offset,
          include: { organization: { select: { id: true, name: true } } },
        }),
      ]);
      res.status(200).json(serializeBigInts({ plans, subscriptions, invoices, limit, offset }));
    },
  );

  router.post(
    "/billing/organizations/:orgId/adjustments",
    requirePlatformPermission(prisma, "platform.billing.manage", { requireStepUp: true }),
    async (req, res) => {
      const { orgId } = orgIdSchema.parse(req.params);
      const input = z
        .object({
          amountMinor: z.string().regex(/^-?\d+$/),
          reason: z.string().trim().min(3).max(300),
        })
        .parse(req.body);
      const adj = await prisma.$transaction(async (tx) => {
        const created = await tx.billingAdjustment.create({
          data: {
            organizationId: orgId,
            amountMinor: BigInt(input.amountMinor),
            currency: "USD",
            reason: input.reason,
            createdById: req.principal!.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: req.principal!.userId,
            action: "platform.billing_adjustment_created",
            resourceType: "billing_adjustment",
            resourceId: created.id,
            ...metaFromReq(req),
            metadataJson: { amountMinor: input.amountMinor, reason: input.reason },
          },
        });
        return created;
      });
      res.status(201).json(serializeBigInts({ adjustment: adj }));
    },
  );

  // 6. Platform Usage & Quota Overview
  router.get(
    "/usage",
    requirePlatformPermission(prisma, "platform.usage.read"),
    async (_req, res) => {
      const [byResourceType, topOrganizations, recentReconciliations] = await Promise.all([
        prisma.usageEvent.groupBy({
          by: ["resourceType"],
          where: { isBillable: true },
          _sum: { quantity: true, estimatedCostPicoUsd: true, estimatedCostMinor: true },
          _count: { id: true },
        }),
        prisma.usageAggregateMonthly.findMany({
          orderBy: { totalEstimatedPicoUsd: "desc" },
          take: 20,
          include: { organization: { select: { id: true, name: true, slug: true } } },
        }),
        prisma.usageReconciliationRun.findMany({
          orderBy: { createdAt: "desc" },
          take: 20,
          include: { organization: { select: { id: true, name: true } } },
        }),
      ]);
      res.status(200).json(
        serializeBigInts({ byResourceType, topOrganizations, recentReconciliations }),
      );
    },
  );

  // 7. Providers & Models Administration (Never Exposes Secrets)
  router.get(
    "/providers",
    requirePlatformPermission(prisma, "platform.providers.read"),
    async (_req, res) => {
      const [health, capabilities, credentialCounts] = await Promise.all([
        routingIntelligence.getProvidersHealth(),
        routingIntelligence.listNormalizedCapabilities(),
        prisma.providerCredential.groupBy({
          by: ["providerId", "isEnabled"],
          _count: { id: true },
        }),
      ]);
      res.status(200).json({ health, capabilities, credentialCounts });
    },
  );

  // 8. Agent Runs & Workflow Operations (Metadata Only)
  router.get(
    "/agents",
    requirePlatformPermission(prisma, "platform.agents.read"),
    async (req, res) => {
      const { limit, offset } = paginationSchema.parse(req.query);
      const [agentRuns, workflowExecutions] = await Promise.all([
        prisma.agentRun.findMany({
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: offset,
          select: {
            id: true,
            workspaceId: true,
            organizationId: true,
            status: true,
            depth: true,
            errorCode: true,
            createdAt: true,
            completedAt: true,
          },
        }),
        prisma.workflowExecution.findMany({
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: offset,
          select: {
            id: true,
            workflowId: true,
            workspaceId: true,
            status: true,
            errorMessage: true,
            startedAt: true,
            completedAt: true,
            createdAt: true,
          },
        }),
      ]);
      res.status(200).json({ agentRuns, workflowExecutions, limit, offset });
    },
  );

  // 9. Background Job Administration (BullMQ)
  router.get(
    "/jobs",
    requirePlatformPermission(prisma, "platform.jobs.read"),
    async (_req, res) => {
      const [counts, jobs, heartbeat] = await Promise.all([
        documentQueue.getJobCounts("waiting", "active", "completed", "failed", "delayed"),
        documentQueue.getJobs(["waiting", "active", "failed", "delayed"], 0, 25),
        redis.get(WORKER_HEARTBEAT_KEY),
      ]);
      res.status(200).json({
        queueName: documentQueue.name,
        workerHeartbeat: heartbeat ?? null,
        counts,
        jobs: jobs.map((j) => ({
          id: j.id,
          name: j.name,
          attemptsMade: j.attemptsMade,
          failedReason: j.failedReason ?? null,
          timestamp: j.timestamp,
          finishedOn: j.finishedOn ?? null,
        })),
      });
    },
  );

  router.post(
    "/jobs/:jobId/retry",
    requirePlatformPermission(prisma, "platform.jobs.manage"),
    async (req, res) => {
      const jobId = z.string().trim().min(1).max(160).parse(req.params.jobId);
      const job = await documentQueue.getJob(jobId);
      if (!job) throw appError("NOT_FOUND", "Background job not found.", 404);
      await job.retry();
      await prisma.auditLog.create({
        data: {
          actorUserId: req.principal!.userId,
          action: "platform.job_retried",
          resourceType: "bullmq_job",
          resourceId: jobId,
          ...metaFromReq(req),
        },
      });
      res.status(200).json({ retried: true, jobId });
    },
  );

  // 10. Security Events & Append-Only Audit Logs
  router.get(
    "/security/events",
    requirePlatformPermission(prisma, "platform.security.read"),
    async (req, res) => {
      const { limit, offset } = paginationSchema.parse(req.query);
      const eventType = typeof req.query.eventType === "string" ? req.query.eventType : undefined;
      const events = await prisma.loginSecurityEvent.findMany({
        where: eventType ? { eventType } : {},
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      });
      res.status(200).json({ events, limit, offset });
    },
  );

  router.get(
    "/audit-logs",
    requirePlatformPermission(prisma, "platform.audit.read"),
    async (req, res) => {
      const { limit, offset } = paginationSchema.parse(req.query);
      const action = typeof req.query.action === "string" ? req.query.action : undefined;
      const logs = await prisma.auditLog.findMany({
        where: action ? { action } : {},
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      });
      res.status(200).json({ auditLogs: logs, limit, offset });
    },
  );

  // 11. Typed Platform Configuration
  router.get(
    "/config",
    requirePlatformPermission(prisma, "platform.config.read"),
    async (_req, res) => {
      const config = await prisma.platformConfiguration.findUnique({ where: { key: "default" } });
      res.status(200).json({ config });
    },
  );

  router.patch(
    "/config",
    requirePlatformPermission(prisma, "platform.config.manage", { requireStepUp: true }),
    async (req, res) => {
      const input = z
        .object({
          platformName: z.string().trim().min(1).max(120).optional(),
          supportEmail: z.string().trim().email().max(320).optional(),
          registrationEnabled: z.boolean().optional(),
          maintenanceMode: z.boolean().optional(),
          defaultMaxWorkspacesPerOrg: z.number().int().min(1).max(1000).optional(),
          featureFlagsJson: z.record(z.string(), z.boolean()).optional(),
          reason: z.string().trim().min(3).max(300),
        })
        .parse(req.body);
      const config = await governance.updatePlatformConfig({
        actorUserId: req.principal!.userId,
        platformName: input.platformName,
        supportEmail: input.supportEmail,
        registrationEnabled: input.registrationEnabled,
        maintenanceMode: input.maintenanceMode,
        defaultMaxWorkspacesPerOrg: input.defaultMaxWorkspacesPerOrg,
        featureFlagsJson: input.featureFlagsJson,
        reason: input.reason,
        ...metaFromReq(req),
      });
      res.status(200).json({ config });
    },
  );

  // 12. Platform Roles & Admin Assignments
  router.get(
    "/platform-roles",
    requirePlatformPermission(prisma, "platform.admins.manage"),
    async (_req, res) => {
      const [roles, memberships] = await Promise.all([
        prisma.platformRole.findMany({
          include: { permissions: { include: { permission: true } } },
        }),
        prisma.platformAdminMembership.findMany({
          include: {
            user: { select: { id: true, email: true, displayName: true, emailVerifiedAt: true } },
            role: { select: { key: true, name: true } },
          },
          orderBy: { createdAt: "desc" },
        }),
      ]);
      res.status(200).json({ roles, memberships });
    },
  );

  router.post(
    "/platform-roles/assign",
    requirePlatformPermission(prisma, "platform.admins.manage", { requireStepUp: true }),
    async (req, res) => {
      const input = z
        .object({
          userId: z.string().uuid(),
          roleKey: z.enum([
            "PLATFORM_SUPER_ADMIN",
            "PLATFORM_ADMIN",
            "PLATFORM_SUPPORT",
            "PLATFORM_BILLING_ADMIN",
            "PLATFORM_SECURITY_ADMIN",
          ]),
          reason: z.string().trim().min(3).max(300),
        })
        .parse(req.body);
      const membership = await governance.assignPlatformRole({
        actorUserId: req.principal!.userId,
        targetUserId: input.userId,
        roleKey: input.roleKey,
        reason: input.reason,
        ...metaFromReq(req),
      });
      res.status(200).json({ membership });
    },
  );

  router.post(
    "/platform-roles/revoke",
    requirePlatformPermission(prisma, "platform.admins.manage", { requireStepUp: true }),
    async (req, res) => {
      const input = z
        .object({
          userId: z.string().uuid(),
          reason: z.string().trim().min(3).max(300),
        })
        .parse(req.body);
      const membership = await governance.revokePlatformRole({
        actorUserId: req.principal!.userId,
        targetUserId: input.userId,
        reason: input.reason,
        ...metaFromReq(req),
      });
      res.status(200).json({ membership });
    },
  );

  // 13. Support Access Governance (Controlled, Time-Limited, Approval-Gated)
  router.get(
    "/support-access",
    requirePlatformPermission(prisma, "platform.security.read"),
    async (req, res) => {
      const { limit, offset } = paginationSchema.parse(req.query);
      const requests = await prisma.supportAccessRequest.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
        include: {
          operator: { select: { id: true, email: true, displayName: true } },
          approvedBy: { select: { id: true, email: true, displayName: true } },
          targetOrganization: { select: { id: true, name: true, slug: true } },
        },
      });
      res.status(200).json({ requests, limit, offset });
    },
  );

  router.post(
    "/support-access/request",
    requirePlatformPermission(prisma, "platform.organizations.read"),
    async (req, res) => {
      const input = z
        .object({
          targetOrganizationId: z.string().uuid(),
          reason: z.string().trim().min(5).max(500),
        })
        .parse(req.body);
      const created = await prisma.$transaction(async (tx) => {
        const r = await tx.supportAccessRequest.create({
          data: {
            operatorUserId: req.principal!.userId,
            targetOrganizationId: input.targetOrganizationId,
            scope: "READ_ONLY_METADATA",
            reason: input.reason,
            status: "PENDING",
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: input.targetOrganizationId,
            actorUserId: req.principal!.userId,
            action: "platform.support_access_requested",
            resourceType: "support_access_request",
            resourceId: r.id,
            ...metaFromReq(req),
            metadataJson: { reason: input.reason },
          },
        });
        return r;
      });
      res.status(201).json({ request: created });
    },
  );

  router.post(
    "/support-access/:id/approve",
    requirePlatformPermission(prisma, "platform.security.manage", { requireStepUp: true }),
    async (req, res) => {
      const { id } = uuidSchema.parse(req.params);
      const input = z
        .object({ ttlMinutes: z.number().int().min(5).max(120).default(30) })
        .parse(req.body ?? {});
      const existing = await prisma.supportAccessRequest.findUnique({ where: { id } });
      if (!existing || existing.status !== "PENDING") {
        throw appError("CONFLICT", "Support access request is not pending approval.", 409);
      }
      if (existing.operatorUserId === req.principal!.userId) {
        throw appError("FORBIDDEN", "Operators cannot approve their own support access request.", 403);
      }
      const updated = await prisma.$transaction(async (tx) => {
        const r = await tx.supportAccessRequest.update({
          where: { id },
          data: {
            status: "APPROVED",
            approvedByUserId: req.principal!.userId,
            expiresAt: new Date(Date.now() + input.ttlMinutes * 60_000),
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: existing.targetOrganizationId,
            actorUserId: req.principal!.userId,
            action: "platform.support_access_approved",
            resourceType: "support_access_request",
            resourceId: id,
            ...metaFromReq(req),
            metadataJson: { ttlMinutes: input.ttlMinutes },
          },
        });
        return r;
      });
      res.status(200).json({ request: updated });
    },
  );

  router.post(
    "/support-access/:id/revoke",
    requirePlatformPermission(prisma, "platform.security.manage"),
    async (req, res) => {
      const { id } = uuidSchema.parse(req.params);
      const existing = await prisma.supportAccessRequest.findUnique({ where: { id } });
      if (!existing) throw appError("NOT_FOUND", "Support access request not found.", 404);
      const updated = await prisma.$transaction(async (tx) => {
        const r = await tx.supportAccessRequest.update({
          where: { id },
          data: { status: "REVOKED", revokedAt: new Date() },
        });
        await tx.auditLog.create({
          data: {
            organizationId: existing.targetOrganizationId,
            actorUserId: req.principal!.userId,
            action: "platform.support_access_revoked",
            resourceType: "support_access_request",
            resourceId: id,
            ...metaFromReq(req),
          },
        });
        return r;
      });
      res.status(200).json({ request: updated });
    },
  );

  router.get(
    "/support-access/:id/verify",
    requirePlatformPermission(prisma, "platform.organizations.read"),
    async (req, res) => {
      const { id } = uuidSchema.parse(req.params);
      const row = await prisma.supportAccessRequest.findUnique({ where: { id } });
      if (
        !row ||
        row.operatorUserId !== req.principal!.userId ||
        row.status !== "APPROVED" ||
        row.revokedAt !== null ||
        !row.expiresAt ||
        row.expiresAt.getTime() <= Date.now()
      ) {
        throw appError("FORBIDDEN", "Support access grant is not active or has expired.", 403);
      }
      res.status(200).json({ active: true, scope: row.scope, expiresAt: row.expiresAt });
    },
  );

  // 14. Stage 7 Observability, Metrics, Traces, SLOs & Alerts
  if (telemetry) {
    router.get(
      "/observability/overview",
      requirePlatformPermission(prisma, "platform.dashboard.read"),
      async (_req, res) => {
        await telemetry.alerts.evaluateAll();
        res.status(200).json({
          slos: evaluatePlatformSlos({ metrics: telemetry.metrics }),
          alerts: telemetry.alerts.getAlerts(),
          errorGroups: telemetry.errors.listGroups(25),
          recentSpans: telemetry.tracer.getRecentSpans(25),
          exporterStats: telemetry.tracer.getExporterStats(),
          metricsSnapshot: telemetry.metrics.getSnapshot(),
        });
      },
    );

    router.get(
      "/observability/metrics",
      requirePlatformPermission(prisma, "platform.dashboard.read"),
      (_req, res) => {
        res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
        res.status(200).send(telemetry.metrics.formatPrometheusText());
      },
    );

    router.get(
      "/observability/traces",
      requirePlatformPermission(prisma, "platform.dashboard.read"),
      (req, res) => {
        const { limit } = paginationSchema.parse(req.query);
        res.status(200).json({ spans: telemetry.tracer.getRecentSpans(limit) });
      },
    );

    router.get(
      "/observability/errors",
      requirePlatformPermission(prisma, "platform.dashboard.read"),
      (req, res) => {
        const { limit } = paginationSchema.parse(req.query);
        res.status(200).json({ errorGroups: telemetry.errors.listGroups(limit) });
      },
    );

    router.get(
      "/observability/alerts",
      requirePlatformPermission(prisma, "platform.dashboard.read"),
      async (_req, res) => {
        await telemetry.alerts.evaluateAll();
        res.status(200).json(telemetry.alerts.getAlerts());
      },
    );
  }

  if (onboardingService) {
    router.get(
      "/onboarding/analytics",
      requirePlatformPermission(prisma, "platform.dashboard.read"),
      async (_req, res) => {
        const analytics = await onboardingService.getPlatformActivationAnalytics();
        res.status(200).json(analytics);
      },
    );
  }

  return router;
};
