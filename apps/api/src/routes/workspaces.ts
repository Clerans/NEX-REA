import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import { assertPermission, resolveOrganizationAccess } from "../rbac/policy.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import type { TenancyService } from "../tenancy/tenancyService.js";

const workspaceMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["OWNER", "ADMIN", "EDITOR", "VIEWER"]).default("EDITOR"),
});

const workspaceMemberUpdateSchema = z.object({
  role: z.enum(["OWNER", "ADMIN", "EDITOR", "VIEWER"]),
});

const workspaceMemberParamsSchema = z.object({
  workspaceId: z.string().uuid(),
  memberId: z.string().uuid(),
});

const createWorkspaceSchema = z.object({
  type: z.enum(["PERSONAL", "ORGANIZATION"]),
  name: z.string().trim().min(1).max(120),
  organizationId: z.string().uuid().optional(),
});

const toSlug = (name: string): string => {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "workspace"}-${randomUUID().slice(0, 8)}`;
};

export const createWorkspacesRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly tenancyService: TenancyService;
}): Router => {
  const { prisma, authenticate, tenancyService } = params;
  const router = Router();

  router.use(authenticate);

  router.get("/", async (req, res) => {
    const userId = req.principal!.userId;
    const workspaces = await prisma.workspace.findMany({
      where: {
        OR: [
          { type: "PERSONAL", ownerUserId: userId },
          {
            type: "ORGANIZATION",
            organization: {
              memberships: {
                some: { userId, status: "ACTIVE" },
              },
            },
          },
        ],
      },
      include: {
        organization: { select: { id: true, name: true, slug: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    res.status(200).json({ workspaces });
  });

  router.post("/", async (req, res) => {
    const userId = req.principal!.userId;
    const input = createWorkspaceSchema.parse(req.body);

    if (input.type === "PERSONAL") {
      const workspace = await prisma.$transaction(async (tx) => {
        const ws = await tx.workspace.create({
          data: {
            type: "PERSONAL",
            name: input.name,
            slug: toSlug(input.name),
            ownerUserId: userId,
            organizationId: null,
          },
        });
        await tx.auditLog.create({
          data: {
            workspaceId: ws.id,
            actorUserId: userId,
            action: "workspace.created",
            resourceType: "workspace",
            resourceId: ws.id,
            correlationId: req.correlationId,
            ipAddress: req.ip || "unknown",
            metadataJson: { type: "PERSONAL" },
          },
        });
        return ws;
      });
      res.status(201).json({ workspace });
      return;
    }

    if (!input.organizationId) {
      throw appError("VALIDATION_ERROR", "organizationId is required for ORGANIZATION workspaces.", 400);
    }

    const orgAccess = await resolveOrganizationAccess(prisma, userId, input.organizationId);
    assertPermission(orgAccess.permissions, "org:manage");

    const workspace = await prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({
        data: {
          type: "ORGANIZATION",
          name: input.name,
          slug: toSlug(input.name),
          ownerUserId: null,
          organizationId: input.organizationId!,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: ws.id,
          organizationId: input.organizationId!,
          actorUserId: userId,
          action: "workspace.created",
          resourceType: "workspace",
          resourceId: ws.id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { type: "ORGANIZATION" },
        },
      });
      return ws;
    });

    res.status(201).json({ workspace });
  });

  router.get(
    "/:workspaceId",
    requireWorkspacePermission(prisma, "workspace:read"),
    async (req, res) => {
      const workspace = await prisma.workspace.findUnique({
        where: { id: req.workspaceAccess!.workspaceId },
        include: { organization: { select: { id: true, name: true, slug: true } } },
      });
      res.status(200).json({
        workspace,
        access: {
          roleKey: req.workspaceAccess!.roleKey,
          permissions: Array.from(req.workspaceAccess!.permissions),
        },
      });
    },
  );

  router.get(
    "/:workspaceId/audit-logs",
    requireWorkspacePermission(prisma, "audit:read"),
    async (req, res) => {
      const logs = await prisma.auditLog.findMany({
        where: { workspaceId: req.workspaceAccess!.workspaceId },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      res.status(200).json({ auditLogs: logs });
    },
  );

  router.get(
    "/:workspaceId/members",
    requireWorkspacePermission(prisma, "workspace:read"),
    async (req, res) => {
      const members = await prisma.workspaceMember.findMany({
        where: { workspaceId: req.workspaceAccess!.workspaceId },
        include: {
          user: { select: { id: true, email: true, displayName: true } },
        },
        orderBy: { createdAt: "asc" },
      });
      res.status(200).json({ members });
    },
  );

  router.post(
    "/:workspaceId/members",
    requireWorkspacePermission(prisma, "workspace:members:manage"),
    async (req, res) => {
      const input = workspaceMemberSchema.parse(req.body);
      const member = await tenancyService.upsertWorkspaceMember({
        workspaceId: req.workspaceAccess!.workspaceId,
        targetUserId: input.userId,
        role: input.role,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(201).json({ member });
    },
  );

  router.patch(
    "/:workspaceId/members/:memberId",
    requireWorkspacePermission(prisma, "workspace:members:manage"),
    async (req, res) => {
      const { workspaceId, memberId } = workspaceMemberParamsSchema.parse(req.params);
      const input = workspaceMemberUpdateSchema.parse(req.body);
      const existing = await prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId },
      });
      if (!existing) throw appError("NOT_FOUND", "Workspace member not found.", 404);
      const member = await tenancyService.upsertWorkspaceMember({
        workspaceId,
        targetUserId: existing.userId,
        role: input.role,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ member });
    },
  );

  router.delete(
    "/:workspaceId/members/:memberId",
    requireWorkspacePermission(prisma, "workspace:members:manage"),
    async (req, res) => {
      const { workspaceId, memberId } = workspaceMemberParamsSchema.parse(req.params);
      await tenancyService.removeWorkspaceMember({
        workspaceId,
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
    "/:workspaceId/archive",
    requireWorkspacePermission(prisma, "workspace:archive"),
    async (req, res) => {
      const workspace = await tenancyService.archiveWorkspace({
        workspaceId: req.workspaceAccess!.workspaceId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ workspace });
    },
  );

  router.post(
    "/:workspaceId/restore",
    requireWorkspacePermission(prisma, "workspace:archive"),
    async (req, res) => {
      const workspace = await tenancyService.restoreWorkspace({
        workspaceId: req.workspaceAccess!.workspaceId,
        audit: {
          actorUserId: req.principal!.userId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
      res.status(200).json({ workspace });
    },
  );

  return router;
};
