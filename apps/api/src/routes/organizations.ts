import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireOrganizationPermission } from "../middleware/authorize.js";
import type { TenancyService } from "../tenancy/tenancyService.js";
import type { SecurityService } from "../auth/securityService.js";

const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

const addMemberSchema = z.object({
  email: z.string().trim().email().max(320),
  roleKey: z.enum(["ADMIN", "BILLING_ADMIN", "MEMBER", "VIEWER"]).default("MEMBER"),
});

const updateMemberSchema = z.object({
  roleKey: z.enum(["OWNER", "ADMIN", "BILLING_ADMIN", "MEMBER", "VIEWER"]).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
});

const createInvitationSchema = z.object({
  email: z.string().trim().email().max(320),
  roleKey: z.enum(["ADMIN", "BILLING_ADMIN", "MEMBER"]).default("MEMBER"),
  expiresInHours: z.number().int().min(1).max(336).optional(),
});

const initiateTransferSchema = z.object({
  targetUserId: z.string().uuid(),
});

const suspendSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

const orgIdParamSchema = z.object({ orgId: z.string().uuid() });
const invParamSchema = z.object({ orgId: z.string().uuid(), invitationId: z.string().uuid() });
const transferParamSchema = z.object({ orgId: z.string().uuid(), transferId: z.string().uuid() });

const memberParamsSchema = z.object({
  orgId: z.string().uuid(),
  memberId: z.string().uuid(),
});

const toSlug = (name: string): string => {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "org"}-${randomUUID().slice(0, 8)}`;
};

export const createOrganizationsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly tenancyService: TenancyService;
  readonly securityService?: SecurityService;
}): Router => {
  const { prisma, authenticate, tenancyService, securityService } = params;
  const router = Router();

  router.use(authenticate);

  router.get("/", async (req, res) => {
    const userId = req.principal!.userId;
    const memberships = await prisma.organizationMembership.findMany({
      where: { userId, status: "ACTIVE" },
      include: {
        organization: true,
        role: { select: { id: true, key: true, name: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    res.status(200).json({
      organizations: memberships.map((m) => ({
        ...m.organization,
        roleKey: m.role.key,
      })),
    });
  });

  router.post("/", async (req, res) => {
    const userId = req.principal!.userId;
    const input = createOrgSchema.parse(req.body);

    const ownerRole = await prisma.role.findFirst({
      where: { key: "OWNER", isSystem: true, organizationId: null },
    });
    if (!ownerRole) {
      throw appError("INTERNAL_ERROR", "System OWNER role is not seeded.", 500);
    }

    const result = await prisma.$transaction(async (tx) => {
      const org = await tx.organization.create({
        data: {
          name: input.name,
          slug: toSlug(input.name),
          createdById: userId,
        },
      });

      await tx.organizationMembership.create({
        data: {
          organizationId: org.id,
          userId,
          roleId: ownerRole.id,
          status: "ACTIVE",
        },
      });

      const defaultWorkspace = await tx.workspace.create({
        data: {
          type: "ORGANIZATION",
          name: `${org.name} Default`,
          slug: `${org.slug}-default`,
          ownerUserId: null,
          organizationId: org.id,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: org.id,
          workspaceId: defaultWorkspace.id,
          actorUserId: userId,
          action: "organization.created",
          resourceType: "organization",
          resourceId: org.id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });

      return { organization: org, defaultWorkspace };
    });

    res.status(201).json(result);
  });

  router.get(
    "/:orgId/members",
    requireOrganizationPermission(prisma, "org:read"),
    async (req, res) => {
      const members = await prisma.organizationMembership.findMany({
        where: { organizationId: req.organizationAccess!.organizationId },
        include: {
          user: { select: { id: true, email: true, displayName: true } },
          role: { select: { id: true, key: true, name: true } },
        },
        orderBy: { createdAt: "asc" },
      });

      res.status(200).json({ members });
    },
  );

  router.post(
    "/:orgId/members",
    requireOrganizationPermission(prisma, "org:members:manage"),
    async (req, res) => {
      const orgId = req.organizationAccess!.organizationId;
      const input = addMemberSchema.parse(req.body);

      const targetUser = await prisma.user.findUnique({
        where: { email: input.email.toLowerCase() },
        select: { id: true, email: true, displayName: true, isActive: true },
      });
      if (!targetUser || !targetUser.isActive) {
        throw appError("NOT_FOUND", "Target user account not found.", 404);
      }

      const role = await prisma.role.findFirst({
        where: { key: input.roleKey, isSystem: true, organizationId: null },
      });
      if (!role) {
        throw appError("NOT_FOUND", `Role '${input.roleKey}' not found.`, 404);
      }

      const existing = await prisma.organizationMembership.findUnique({
        where: { organizationId_userId: { organizationId: orgId, userId: targetUser.id } },
      });
      if (existing) {
        throw appError("CONFLICT", "User is already a member of this organization.", 409);
      }

      const member = await prisma.$transaction(async (tx) => {
        const created = await tx.organizationMembership.create({
          data: {
            organizationId: orgId,
            userId: targetUser.id,
            roleId: role.id,
            status: "ACTIVE",
          },
          include: {
            user: { select: { id: true, email: true, displayName: true } },
            role: { select: { id: true, key: true, name: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: req.principal!.userId,
            action: "organization.member_added",
            resourceType: "organization_membership",
            resourceId: created.id,
            correlationId: req.correlationId,
            ipAddress: req.ip || "unknown",
            metadataJson: { targetUserId: targetUser.id, roleKey: role.key },
          },
        });

        return created;
      });

      res.status(201).json({ member });
    },
  );

  router.patch(
    "/:orgId/members/:memberId",
    requireOrganizationPermission(prisma, "org:members:manage"),
    async (req, res) => {
      const { orgId, memberId } = memberParamsSchema.parse(req.params);
      const input = updateMemberSchema.parse(req.body);

      const targetMember = await prisma.organizationMembership.findFirst({
        where: { id: memberId, organizationId: orgId },
        include: { role: true },
      });
      if (!targetMember) {
        throw appError("NOT_FOUND", "Organization membership not found.", 404);
      }

      // Prevent removing or demoting the last active OWNER
      if (
        targetMember.role.key === "OWNER" &&
        ((input.roleKey && input.roleKey !== "OWNER") || input.status === "SUSPENDED")
      ) {
        const activeOwnerCount = await prisma.organizationMembership.count({
          where: {
            organizationId: orgId,
            status: "ACTIVE",
            role: { key: "OWNER" },
          },
        });
        if (activeOwnerCount <= 1) {
          throw appError("CONFLICT", "Organization must retain at least one active OWNER.", 409);
        }
      }

      let nextRoleId = targetMember.roleId;
      if (input.roleKey) {
        if (input.roleKey === "OWNER" && req.organizationAccess!.roleKey !== "OWNER") {
          throw appError("FORBIDDEN", "Only an organization OWNER can grant OWNER role.", 403);
        }
        const role = await prisma.role.findFirst({
          where: { key: input.roleKey, isSystem: true, organizationId: null },
        });
        if (!role) {
          throw appError("NOT_FOUND", `Role '${input.roleKey}' not found.`, 404);
        }
        nextRoleId = role.id;
      }

      const updated = await prisma.$transaction(async (tx) => {
        const row = await tx.organizationMembership.update({
          where: { id: targetMember.id },
          data: {
            roleId: nextRoleId,
            ...(input.status ? { status: input.status } : {}),
          },
          include: {
            user: { select: { id: true, email: true, displayName: true } },
            role: { select: { id: true, key: true, name: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId: req.principal!.userId,
            action: "organization.member_updated",
            resourceType: "organization_membership",
            resourceId: row.id,
            correlationId: req.correlationId,
            ipAddress: req.ip || "unknown",
            metadataJson: { roleKey: row.role.key, status: row.status },
          },
        });

        return row;
      });

      res.status(200).json({ member: updated });
    },
  );

  router.get(
    "/:orgId",
    requireOrganizationPermission(prisma, "org:read", { allowSuspended: true }),
    async (req, res) => {
      const { orgId } = orgIdParamSchema.parse(req.params);
      const organization = await prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
      res.status(200).json({
        organization,
        roleKey: req.organizationAccess!.roleKey,
      });
    },
  );

  router.delete(
    "/:orgId/members/:memberId",
    requireOrganizationPermission(prisma, "org:members:manage"),
    async (req, res) => {
      const { orgId, memberId } = memberParamsSchema.parse(req.params);
      await tenancyService.removeOrganizationMember({
        organizationId: orgId,
        memberId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ removed: true });
    },
  );

  router.post(
    "/:orgId/invitations",
    requireOrganizationPermission(prisma, "org:invitations:manage"),
    async (req, res) => {
      const { orgId } = orgIdParamSchema.parse(req.params);
      const input = createInvitationSchema.parse(req.body);
      const result = await tenancyService.createInvitation({
        organizationId: orgId,
        email: input.email,
        roleKey: input.roleKey,
        ...(input.expiresInHours !== undefined ? { expiresInHours: input.expiresInHours } : {}),
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(201).json(result);
    },
  );

  router.get(
    "/:orgId/invitations",
    requireOrganizationPermission(prisma, "org:invitations:manage"),
    async (req, res) => {
      const { orgId } = orgIdParamSchema.parse(req.params);
      const invitations = await prisma.organizationInvitation.findMany({
        where: { organizationId: orgId },
        select: {
          id: true,
          organizationId: true,
          email: true,
          roleKey: true,
          status: true,
          expiresAt: true,
          acceptedAt: true,
          revokedAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      });
      res.status(200).json({ invitations });
    },
  );

  router.post(
    "/:orgId/invitations/:invitationId/revoke",
    requireOrganizationPermission(prisma, "org:invitations:manage"),
    async (req, res) => {
      const { orgId, invitationId } = invParamSchema.parse(req.params);
      const invitation = await tenancyService.revokeInvitation({
        organizationId: orgId,
        invitationId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ invitation });
    },
  );

  router.post(
    "/:orgId/ownership-transfers",
    requireOrganizationPermission(prisma, "org:ownership:transfer"),
    async (req, res) => {
      const { orgId } = orgIdParamSchema.parse(req.params);
      const input = initiateTransferSchema.parse(req.body);
      const transfer = await tenancyService.initiateOwnershipTransfer({
        organizationId: orgId,
        targetUserId: input.targetUserId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(201).json({ transfer });
    },
  );

  router.post(
    "/:orgId/ownership-transfers/:transferId/accept",
    requireOrganizationPermission(prisma, "org:read"),
    async (req, res) => {
      const { orgId, transferId } = transferParamSchema.parse(req.params);
      const result = await tenancyService.acceptOwnershipTransfer({
        organizationId: orgId,
        transferId,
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
    "/:orgId/suspend",
    requireOrganizationPermission(prisma, "org:suspend"),
    async (req, res) => {
      const { orgId } = orgIdParamSchema.parse(req.params);
      const input = suspendSchema.parse(req.body ?? {});
      const organization = await tenancyService.suspendOrganization({
        organizationId: orgId,
        ...(input.reason ? { reason: input.reason } : {}),
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ organization });
    },
  );

  router.post(
    "/:orgId/reactivate",
    requireOrganizationPermission(prisma, "org:suspend", { allowSuspended: true }),
    async (req, res) => {
      const { orgId } = orgIdParamSchema.parse(req.params);
      const organization = await tenancyService.reactivateOrganization({
        organizationId: orgId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ organization });
    },
  );

  if (securityService) {
    router.get(
      "/:orgId/security/policy",
      requireOrganizationPermission(prisma, "org:read"),
      async (req, res) => {
        const { orgId } = orgIdParamSchema.parse(req.params);
        const policy = await securityService.getOrganizationSecurityPolicy(orgId);
        res.status(200).json({ policy });
      },
    );

    router.patch(
      "/:orgId/security/policy",
      requireOrganizationPermission(prisma, "org:manage"),
      async (req, res) => {
        const { orgId } = orgIdParamSchema.parse(req.params);
        const input = z
          .object({
            mfaPolicy: z
              .enum(["MFA_OPTIONAL", "MFA_REQUIRED_FOR_ADMINS", "MFA_REQUIRED_FOR_ALL_MEMBERS"])
              .optional(),
            requireVerifiedEmail: z.boolean().optional(),
            sessionMaxAgeHours: z.number().int().min(1).max(720).optional(),
            stepUpTtlMinutes: z.number().int().min(1).max(60).optional(),
          })
          .parse(req.body);
        const policy = await securityService.updateOrganizationSecurityPolicy({
          organizationId: orgId,
          actorUserId: req.principal!.userId,
          sessionId: req.principal!.sessionId,
          ...(input.mfaPolicy !== undefined ? { mfaPolicy: input.mfaPolicy } : {}),
          ...(input.requireVerifiedEmail !== undefined
            ? { requireVerifiedEmail: input.requireVerifiedEmail }
            : {}),
          ...(input.sessionMaxAgeHours !== undefined
            ? { sessionMaxAgeHours: input.sessionMaxAgeHours }
            : {}),
          ...(input.stepUpTtlMinutes !== undefined
            ? { stepUpTtlMinutes: input.stepUpTtlMinutes }
            : {}),
          meta: {
            correlationId: req.correlationId,
            ipAddress: req.ip || "unknown",
            userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
          },
        });
        res.status(200).json({ policy });
      },
    );
  }

  return router;
};
