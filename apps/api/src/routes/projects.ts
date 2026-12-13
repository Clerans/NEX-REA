import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import { assertPermission, resolveProjectAccess } from "../rbac/policy.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });
const memberParamsSchema = z.object({ id: z.string().uuid(), memberId: z.string().uuid() });
const providerEnum = z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]);

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(140),
  description: z.string().trim().max(2000).optional(),
  instructions: z.string().max(64_000).optional(),
  preferredProvider: providerEnum.optional(),
  preferredModel: z.string().trim().min(1).max(200).optional(),
});

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  instructions: z.string().max(64_000).nullable().optional(),
  preferredProvider: providerEnum.nullable().optional(),
  preferredModel: z.string().trim().min(1).max(200).nullable().optional(),
  isArchived: z.boolean().optional(),
});

const addProjectMemberSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(["OWNER", "EDITOR", "VIEWER"]).default("EDITOR"),
});

const createProjectConversationSchema = z.object({
  title: z.string().trim().min(1).max(240).default("New Project Thread"),
  systemPrompt: z.string().max(64_000).optional(),
});

export const createProjectsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
}): Router => {
  const { prisma, authenticate } = params;
  const router = Router();

  router.use(authenticate);

  router.get(
    "/workspaces/:workspaceId/projects",
    requireWorkspacePermission(prisma, "project:read"),
    async (req, res) => {
      const access = req.workspaceAccess!;
      const userId = req.principal!.userId;
      const isWorkspaceAdmin =
        access.workspaceType === "PERSONAL" ||
        access.roleKey === "OWNER" ||
        access.roleKey === "ADMIN";

      const rows = await prisma.project.findMany({
        where: {
          workspaceId: access.workspaceId,
          isArchived: false,
          ...(isWorkspaceAdmin
            ? {}
            : {
                OR: [
                  { createdById: userId },
                  { members: { none: {} } },
                  { members: { some: { userId } } },
                ],
              }),
        },
        include: {
          _count: { select: { documents: true, conversations: true, artifacts: true } },
        },
        orderBy: { updatedAt: "desc" },
      });

      res.status(200).json({ projects: rows });
    },
  );

  router.post(
    "/workspaces/:workspaceId/projects",
    requireWorkspacePermission(prisma, "project:write"),
    async (req, res) => {
      const access = req.workspaceAccess!;
      const userId = req.principal!.userId;
      const input = createProjectSchema.parse(req.body);

      const project = await prisma.$transaction(async (tx) => {
        const created = await tx.project.create({
          data: {
            workspaceId: access.workspaceId,
            createdById: userId,
            name: input.name,
            description: input.description ?? null,
            instructions: input.instructions ?? null,
            preferredProvider: input.preferredProvider ?? null,
            preferredModel: input.preferredModel ?? null,
          },
          include: {
            _count: { select: { documents: true, conversations: true, artifacts: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            workspaceId: access.workspaceId,
            organizationId: access.organizationId,
            actorUserId: userId,
            action: "project.created",
            resourceType: "project",
            resourceId: created.id,
            correlationId: req.correlationId,
            ipAddress: req.ip || "unknown",
            metadataJson: { name: created.name },
          },
        });

        return created;
      });

      res.status(201).json({ project });
    },
  );

  router.get("/projects/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, id);

    const [documents, conversations, members, activity] = await Promise.all([
      prisma.projectDocument.findMany({
        where: { projectId: id },
        select: {
          id: true,
          workspaceId: true,
          projectId: true,
          filename: true,
          mimeType: true,
          format: true,
          byteSize: true,
          sha256: true,
          status: true,
          errorMessage: true,
          chunkCount: true,
          pageCount: true,
          isScanned: true,
          metadataJson: true,
          processingAttempt: true,
          queuedAt: true,
          startedAt: true,
          completedAt: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.conversation.findMany({
        where: { projectId: id, isArchived: false },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.projectMember.findMany({
        where: { projectId: id },
        include: { user: { select: { id: true, email: true, displayName: true } } },
        orderBy: { createdAt: "asc" },
      }),
      prisma.auditLog.findMany({
        where: {
          workspaceId: resolved.project.workspaceId,
          resourceId: id,
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
    ]);

    res.status(200).json({
      project: resolved.project,
      access: {
        canRead: resolved.canRead,
        canWrite: resolved.canWrite,
        canDelete: resolved.canDelete,
      },
      documents,
      conversations,
      members,
      activity,
    });
  });

  router.patch("/projects/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, id);
    if (!resolved.canWrite) {
      throw appError("FORBIDDEN", "You do not have write permission for this project.", 403);
    }

    const input = updateProjectSchema.parse(req.body);
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.project.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
          ...(input.preferredProvider !== undefined ? { preferredProvider: input.preferredProvider } : {}),
          ...(input.preferredModel !== undefined ? { preferredModel: input.preferredModel } : {}),
          ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: resolved.project.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.updated",
          resourceType: "project",
          resourceId: id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { fields: Object.keys(input) },
        },
      });

      return row;
    });

    res.status(200).json({ project: updated });
  });

  router.delete("/projects/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, id);
    if (!resolved.canDelete) {
      throw appError("FORBIDDEN", "You do not have permission to delete this project.", 403);
    }

    await prisma.$transaction(async (tx) => {
      await tx.project.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          workspaceId: resolved.project.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.deleted",
          resourceType: "project",
          resourceId: id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
        },
      });
    });

    res.status(204).send();
  });

  router.post("/projects/:id/members", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, id);
    if (!resolved.canDelete) {
      throw appError("FORBIDDEN", "Only project owners or workspace admins can manage project access.", 403);
    }
    if (!resolved.workspaceAccess.organizationId) {
      throw appError("VALIDATION_ERROR", "Project members can only be assigned in organization workspaces.", 400);
    }

    const input = addProjectMemberSchema.parse(req.body);
    const targetUser = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
    if (!targetUser) {
      throw appError("NOT_FOUND", "User not found.", 404);
    }

    const orgMember = await prisma.organizationMembership.findUnique({
      where: {
        organizationId_userId: {
          organizationId: resolved.workspaceAccess.organizationId,
          userId: targetUser.id,
        },
      },
    });
    if (!orgMember || orgMember.status !== "ACTIVE") {
      throw appError("VALIDATION_ERROR", "User must be an active member of the organization.", 400);
    }

    const member = await prisma.$transaction(async (tx) => {
      // Ensure project creator retains OWNER entry when explicit access restrictions are enabled
      await tx.projectMember.upsert({
        where: { projectId_userId: { projectId: id, userId: resolved.project.createdById } },
        create: { projectId: id, userId: resolved.project.createdById, role: "OWNER" },
        update: {},
      });

      const saved = await tx.projectMember.upsert({
        where: { projectId_userId: { projectId: id, userId: targetUser.id } },
        create: { projectId: id, userId: targetUser.id, role: input.role },
        update: { role: input.role },
        include: { user: { select: { id: true, email: true, displayName: true } } },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: resolved.project.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.member.updated",
          resourceType: "project",
          resourceId: id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { targetUserId: targetUser.id, role: input.role },
        },
      });

      return saved;
    });

    res.status(201).json({ member });
  });

  router.delete("/projects/:id/members/:memberId", async (req, res) => {
    const { id, memberId } = memberParamsSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, id);
    if (!resolved.canDelete) {
      throw appError("FORBIDDEN", "Only project owners or workspace admins can manage project access.", 403);
    }

    const deleted = await prisma.projectMember.deleteMany({
      where: { id: memberId, projectId: id },
    });
    if (deleted.count === 0) {
      throw appError("NOT_FOUND", "Project member not found.", 404);
    }
    res.status(204).send();
  });

  router.post("/projects/:id/conversations", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, id);
    assertPermission(resolved.workspaceAccess.permissions, "conversation:write");
    if (!resolved.canWrite) {
      throw appError("FORBIDDEN", "Read-only project members cannot create project conversations.", 403);
    }

    const input = createProjectConversationSchema.parse(req.body ?? {});
    const convId = randomUUID();
    const branchId = randomUUID();
    const systemPrompt = input.systemPrompt ?? resolved.project.instructions ?? null;

    const result = await prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.create({
        data: {
          id: convId,
          workspaceId: resolved.project.workspaceId,
          projectId: id,
          createdById: req.principal!.userId,
          title: input.title,
          systemPrompt,
          activeBranchId: branchId,
        },
      });
      const mainBranch = await tx.conversationBranch.create({
        data: {
          id: branchId,
          conversationId: convId,
          name: "main",
          headMessageId: null,
          parentBranchId: null,
          forkFromMessageId: null,
          createdById: req.principal!.userId,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: resolved.project.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.conversation.created",
          resourceType: "project",
          resourceId: id,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { conversationId: convId },
        },
      });
      return { conversation, mainBranch };
    });

    res.status(201).json(result);
  });

  return router;
};
