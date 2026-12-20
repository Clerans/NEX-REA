import type { NextFunction, Request, Response } from "express";
import { appError } from "@nexvision/shared";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

export const PLATFORM_PERMISSIONS = [
  { key: "platform.dashboard.read", description: "Read platform-wide operational overview metrics" },
  { key: "platform.organizations.read", description: "Search and inspect platform organizations" },
  { key: "platform.organizations.manage", description: "Suspend and reactivate organizations" },
  { key: "platform.users.read", description: "Search and inspect platform user identities" },
  { key: "platform.users.manage", description: "Suspend/reactivate users and revoke sessions" },
  { key: "platform.billing.read", description: "View platform plans, subscriptions, invoices, and payments" },
  { key: "platform.billing.manage", description: "Manage platform plans, adjustments, and reconciliation" },
  { key: "platform.usage.read", description: "View platform-wide usage, quotas, and aggregates" },
  { key: "platform.providers.read", description: "View provider health, capabilities, and routing telemetry" },
  { key: "platform.providers.manage", description: "Manage model availability and provider policies" },
  { key: "platform.agents.read", description: "View operational agent runs, workflows, and schedules" },
  { key: "platform.jobs.read", description: "Inspect BullMQ background queues and worker heartbeats" },
  { key: "platform.jobs.manage", description: "Retry or cancel supported background jobs" },
  { key: "platform.security.read", description: "View platform login security events and support requests" },
  { key: "platform.security.manage", description: "Manage support access approvals and security governance" },
  { key: "platform.audit.read", description: "Inspect append-only platform and tenant audit logs" },
  { key: "platform.config.read", description: "Read approved platform configuration" },
  { key: "platform.config.manage", description: "Update approved platform configuration" },
  { key: "platform.admins.manage", description: "Assign and revoke platform administrator roles" },
] as const;

export type PlatformPermissionKey = (typeof PLATFORM_PERMISSIONS)[number]["key"];

export const PLATFORM_ROLE_DEFINITIONS: ReadonlyArray<{
  readonly key:
    | "PLATFORM_SUPER_ADMIN"
    | "PLATFORM_ADMIN"
    | "PLATFORM_SUPPORT"
    | "PLATFORM_BILLING_ADMIN"
    | "PLATFORM_SECURITY_ADMIN";
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly PlatformPermissionKey[];
}> = [
  {
    key: "PLATFORM_SUPER_ADMIN",
    name: "Platform Super Administrator",
    description: "Full platform governance, admin role management, and high-impact controls",
    permissions: PLATFORM_PERMISSIONS.map((p) => p.key),
  },
  {
    key: "PLATFORM_ADMIN",
    name: "Platform Administrator",
    description: "General platform operations across organizations, users, providers, jobs, and audit",
    permissions: [
      "platform.dashboard.read",
      "platform.organizations.read",
      "platform.organizations.manage",
      "platform.users.read",
      "platform.users.manage",
      "platform.billing.read",
      "platform.usage.read",
      "platform.providers.read",
      "platform.agents.read",
      "platform.jobs.read",
      "platform.jobs.manage",
      "platform.audit.read",
      "platform.config.read",
    ],
  },
  {
    key: "PLATFORM_SUPPORT",
    name: "Platform Support",
    description: "Read-only customer support metadata and security overview",
    permissions: [
      "platform.dashboard.read",
      "platform.organizations.read",
      "platform.users.read",
      "platform.agents.read",
      "platform.security.read",
    ],
  },
  {
    key: "PLATFORM_BILLING_ADMIN",
    name: "Platform Billing Administrator",
    description: "Manage platform subscription plans, invoices, adjustments, and usage reconciliation",
    permissions: [
      "platform.dashboard.read",
      "platform.organizations.read",
      "platform.billing.read",
      "platform.billing.manage",
      "platform.usage.read",
    ],
  },
  {
    key: "PLATFORM_SECURITY_ADMIN",
    name: "Platform Security Administrator",
    description: "Security events, audit logs, and support access governance",
    permissions: [
      "platform.dashboard.read",
      "platform.users.read",
      "platform.security.read",
      "platform.security.manage",
      "platform.audit.read",
    ],
  },
];

export const ensurePlatformRbacSeedData = async (prisma: PrismaClient): Promise<void> => {
  await prisma.platformPermission.createMany({
    data: PLATFORM_PERMISSIONS.map((p) => ({ key: p.key, description: p.description })),
    skipDuplicates: true,
  });

  const permRows = await prisma.platformPermission.findMany();
  const permByKey = new Map(permRows.map((p) => [p.key, p.id]));

  for (const roleDef of PLATFORM_ROLE_DEFINITIONS) {
    const role = await prisma.platformRole.upsert({
      where: { key: roleDef.key },
      create: {
        key: roleDef.key,
        name: roleDef.name,
        description: roleDef.description,
      },
      update: {
        name: roleDef.name,
        description: roleDef.description,
      },
    });

    const mappings = roleDef.permissions
      .map((pk) => permByKey.get(pk))
      .filter((id): id is string => Boolean(id))
      .map((permissionId) => ({ roleId: role.id, permissionId }));

    if (mappings.length > 0) {
      await prisma.platformRolePermission.createMany({
        data: mappings,
        skipDuplicates: true,
      });
    }
  }

  await prisma.platformConfiguration.upsert({
    where: { key: "default" },
    create: {
      key: "default",
      platformName: "NEXVISION AI",
      supportEmail: "support@nexvision.ai",
      registrationEnabled: true,
      maintenanceMode: false,
      defaultMaxWorkspacesPerOrg: 25,
      featureFlagsJson: {},
    },
    update: {},
  });
};

export interface PlatformAccessContext {
  readonly userId: string;
  readonly sessionId: string;
  readonly roleKey: string;
  readonly permissions: ReadonlySet<string>;
}

declare global {
  namespace Express {
    interface Request {
      platformAccess?: PlatformAccessContext;
    }
  }
}

export const resolvePlatformAccess = async (
  prisma: PrismaClient,
  userId: string,
  sessionId: string,
  opts?: { readonly requireStepUp?: boolean },
): Promise<PlatformAccessContext> => {
  const [membership, user, session] = await Promise.all([
    prisma.platformAdminMembership.findUnique({
      where: { userId },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, emailVerifiedAt: true },
    }),
    prisma.session.findUnique({
      where: { id: sessionId },
      select: { revokedAt: true, assuranceLevel: true, mfaVerifiedAt: true, lastStepUpAt: true },
    }),
  ]);

  if (!membership || !membership.isActive || membership.revokedAt !== null) {
    throw appError("FORBIDDEN", "Platform administrator privileges are required.", 403);
  }
  if (!user || !user.isActive) {
    throw appError("FORBIDDEN", "Account is inactive.", 403);
  }
  if (!user.emailVerifiedAt) {
    throw appError("FORBIDDEN", "Platform administrators must verify their email address.", 403);
  }
  if (!session || session.revokedAt !== null) {
    throw appError("UNAUTHORIZED", "Active session required.", 401);
  }
  if (
    session.assuranceLevel !== "MFA_VERIFIED" &&
    session.assuranceLevel !== "STEP_UP_VERIFIED"
  ) {
    throw appError(
      "FORBIDDEN",
      "Platform administration requires an MFA-verified session.",
      403,
    );
  }

  if (opts?.requireStepUp) {
    const recentStep = session.lastStepUpAt ?? session.mfaVerifiedAt;
    if (!recentStep || Date.now() - recentStep.getTime() > 10 * 60_000) {
      throw appError(
        "FORBIDDEN",
        "Recent MFA / step-up verification is required for this privileged operation.",
        403,
      );
    }
  }

  return {
    userId,
    sessionId,
    roleKey: membership.role.key,
    permissions: new Set(membership.role.permissions.map((rp) => rp.permission.key)),
  };
};

export const requirePlatformPermission = (
  prisma: PrismaClient,
  permission: PlatformPermissionKey,
  opts?: { readonly requireStepUp?: boolean },
) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.principal) {
      next(appError("UNAUTHORIZED", "Authentication required.", 401));
      return;
    }
    const access = await resolvePlatformAccess(
      prisma,
      req.principal.userId,
      req.principal.sessionId,
      opts,
    );
    if (!access.permissions.has(permission)) {
      next(appError("FORBIDDEN", `Missing required platform permission: ${permission}`, 403));
      return;
    }
    req.platformAccess = access;
    next();
  };

export class PlatformGovernanceService {
  constructor(private readonly prisma: PrismaClient) {}

  public async assignPlatformRole(params: {
    readonly actorUserId: string;
    readonly targetUserId: string;
    readonly roleKey:
      | "PLATFORM_SUPER_ADMIN"
      | "PLATFORM_ADMIN"
      | "PLATFORM_SUPPORT"
      | "PLATFORM_BILLING_ADMIN"
      | "PLATFORM_SECURITY_ADMIN";
    readonly reason: string;
    readonly correlationId: string;
    readonly ipAddress: string;
  }) {
    if (params.actorUserId === params.targetUserId) {
      throw appError(
        "FORBIDDEN",
        "Platform administrators cannot modify their own platform role.",
        403,
      );
    }

    const [targetUser, role, existing] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: params.targetUserId } }),
      this.prisma.platformRole.findUnique({ where: { key: params.roleKey } }),
      this.prisma.platformAdminMembership.findUnique({
        where: { userId: params.targetUserId },
        include: { role: true },
      }),
    ]);

    if (!targetUser) throw appError("NOT_FOUND", "Target user not found.", 404);
    if (!role) throw appError("NOT_FOUND", "Platform role not found.", 404);

    if (existing?.isActive && existing.role.key === "PLATFORM_SUPER_ADMIN" && params.roleKey !== "PLATFORM_SUPER_ADMIN") {
      const superCount = await this.prisma.platformAdminMembership.count({
        where: { isActive: true, revokedAt: null, role: { key: "PLATFORM_SUPER_ADMIN" } },
      });
      if (superCount <= 1) {
        throw appError("CONFLICT", "Cannot demote the last active PLATFORM_SUPER_ADMIN.", 409);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.platformAdminMembership.upsert({
        where: { userId: params.targetUserId },
        create: {
          userId: params.targetUserId,
          roleId: role.id,
          isActive: true,
          assignedById: params.actorUserId,
          revokedAt: null,
        },
        update: {
          roleId: role.id,
          isActive: true,
          assignedById: params.actorUserId,
          revokedAt: null,
        },
        include: {
          user: { select: { id: true, email: true, displayName: true } },
          role: { select: { key: true, name: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          action: "platform.admin_role_assigned",
          resourceType: "platform_admin_membership",
          resourceId: saved.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
          metadataJson: {
            targetUserId: params.targetUserId,
            roleKey: params.roleKey,
            reason: params.reason,
          },
        },
      });

      return saved;
    });
  }

  public async revokePlatformRole(params: {
    readonly actorUserId: string;
    readonly targetUserId: string;
    readonly reason: string;
    readonly correlationId: string;
    readonly ipAddress: string;
  }) {
    if (params.actorUserId === params.targetUserId) {
      throw appError("FORBIDDEN", "Cannot revoke your own platform administrator role.", 403);
    }

    const existing = await this.prisma.platformAdminMembership.findUnique({
      where: { userId: params.targetUserId },
      include: { role: true },
    });
    if (!existing || !existing.isActive) {
      throw appError("NOT_FOUND", "Active platform administrator membership not found.", 404);
    }

    if (existing.role.key === "PLATFORM_SUPER_ADMIN") {
      const superCount = await this.prisma.platformAdminMembership.count({
        where: { isActive: true, revokedAt: null, role: { key: "PLATFORM_SUPER_ADMIN" } },
      });
      if (superCount <= 1) {
        throw appError("CONFLICT", "Cannot revoke the last active PLATFORM_SUPER_ADMIN.", 409);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.platformAdminMembership.update({
        where: { id: existing.id },
        data: { isActive: false, revokedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          action: "platform.admin_role_revoked",
          resourceType: "platform_admin_membership",
          resourceId: existing.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
          metadataJson: {
            targetUserId: params.targetUserId,
            previousRole: existing.role.key,
            reason: params.reason,
          },
        },
      });

      return updated;
    });
  }

  public async updatePlatformConfig(params: {
    readonly actorUserId: string;
    readonly platformName?: string | undefined;
    readonly supportEmail?: string | undefined;
    readonly registrationEnabled?: boolean | undefined;
    readonly maintenanceMode?: boolean | undefined;
    readonly defaultMaxWorkspacesPerOrg?: number | undefined;
    readonly featureFlagsJson?: Record<string, boolean> | undefined;
    readonly reason: string;
    readonly correlationId: string;
    readonly ipAddress: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.platformConfiguration.upsert({
        where: { key: "default" },
        create: {
          key: "default",
          platformName: params.platformName ?? "NEXVISION AI",
          supportEmail: params.supportEmail ?? "support@nexvision.ai",
          registrationEnabled: params.registrationEnabled ?? true,
          maintenanceMode: params.maintenanceMode ?? false,
          defaultMaxWorkspacesPerOrg: params.defaultMaxWorkspacesPerOrg ?? 25,
          featureFlagsJson: (params.featureFlagsJson ?? {}) as Prisma.InputJsonValue,
          updatedById: params.actorUserId,
        },
        update: {
          ...(params.platformName !== undefined ? { platformName: params.platformName } : {}),
          ...(params.supportEmail !== undefined ? { supportEmail: params.supportEmail } : {}),
          ...(params.registrationEnabled !== undefined
            ? { registrationEnabled: params.registrationEnabled }
            : {}),
          ...(params.maintenanceMode !== undefined
            ? { maintenanceMode: params.maintenanceMode }
            : {}),
          ...(params.defaultMaxWorkspacesPerOrg !== undefined
            ? { defaultMaxWorkspacesPerOrg: params.defaultMaxWorkspacesPerOrg }
            : {}),
          ...(params.featureFlagsJson !== undefined
            ? { featureFlagsJson: params.featureFlagsJson as Prisma.InputJsonValue }
            : {}),
          updatedById: params.actorUserId,
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          action: "platform.config_updated",
          resourceType: "platform_configuration",
          resourceId: updated.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
          metadataJson: { reason: params.reason },
        },
      });

      return updated;
    });
  }
}
