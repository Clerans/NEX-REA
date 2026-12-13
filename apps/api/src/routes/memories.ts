import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import { assertSafeMemoryContent } from "@nexvision/memory";
import type { PrismaClient } from "../generated/prisma/client.js";
import { resolveProjectAccess } from "../rbac/policy.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const memoryTypeSchema = z.enum([
  "PROJECT_INSTRUCTION",
  "USER_FACT",
  "DOCUMENT_KNOWLEDGE",
  "CONVERSATION_SUMMARY",
  "PROJECT_PREFERENCE",
]);

const memoryStatusSchema = z.enum(["PENDING_APPROVAL", "APPROVED", "ARCHIVED"]);

const createMemorySchema = z.object({
  memoryType: memoryTypeSchema,
  status: memoryStatusSchema.default("APPROVED"),
  title: z.string().trim().min(1).max(180),
  content: z.string().trim().min(1).max(16_000),
  sourceRef: z.string().trim().max(240).optional(),
  sourceDocumentId: z.string().uuid().optional(),
  expiresAt: z.string().datetime().optional(),
});

const updateMemorySchema = z.object({
  title: z.string().trim().min(1).max(180).optional(),
  content: z.string().trim().min(1).max(16_000).optional(),
  status: memoryStatusSchema.optional(),
  sourceRef: z.string().trim().max(240).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  changeReason: z.string().trim().max(240).optional(),
});

export const createMemoriesRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
}): Router => {
  const { prisma, authenticate } = params;
  const router = Router();

  router.use(authenticate);

  router.get("/projects/:id/memories", async (req, res) => {
    const { id: projectId } = uuidParamSchema.parse(req.params);
    await resolveProjectAccess(prisma, req.principal!.userId, projectId);

    const includeExpired = req.query.includeExpired === "true";
    const now = new Date();
    const memories = await prisma.projectMemory.findMany({
      where: {
        projectId,
        ...(includeExpired
          ? {}
          : {
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            }),
      },
      include: {
        history: { orderBy: { version: "desc" }, take: 5 },
      },
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    });

    res.status(200).json({ memories });
  });

  router.post("/projects/:id/memories", async (req, res) => {
    const { id: projectId } = uuidParamSchema.parse(req.params);
    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, projectId);
    if (!resolved.canWrite) {
      throw appError("FORBIDDEN", "Read-only project members cannot create project memories.", 403);
    }

    const input = createMemorySchema.parse(req.body);
    assertSafeMemoryContent(input.title, input.content);

    if (input.sourceDocumentId) {
      const sourceDoc = await prisma.projectDocument.findFirst({
        where: { id: input.sourceDocumentId, workspaceId: resolved.project.workspaceId },
      });
      if (!sourceDoc) {
        throw appError("FORBIDDEN", "Source document does not belong to this workspace.", 403);
      }
    }

    const memory = await prisma.$transaction(async (tx) => {
      const created = await tx.projectMemory.create({
        data: {
          workspaceId: resolved.project.workspaceId,
          projectId,
          createdById: req.principal!.userId,
          memoryType: input.memoryType,
          status: input.status,
          title: input.title,
          content: input.content,
          sourceRef: input.sourceRef ?? `user:${req.principal!.email}`,
          sourceDocumentId: input.sourceDocumentId ?? null,
          version: 1,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        },
      });

      await tx.projectMemoryHistory.create({
        data: {
          memoryId: created.id,
          version: 1,
          previousContent: null,
          newContent: input.content,
          changedById: req.principal!.userId,
          changeReason: "Initial creation",
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: resolved.project.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.memory.created",
          resourceType: "project",
          resourceId: projectId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { memoryId: created.id, memoryType: created.memoryType },
        },
      });

      return created;
    });

    res.status(201).json({ memory });
  });

  router.patch("/memories/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const existing = await prisma.projectMemory.findUnique({ where: { id } });
    if (!existing) {
      throw appError("NOT_FOUND", "Memory entry not found.", 404);
    }

    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, existing.projectId);
    if (!resolved.canWrite) {
      throw appError("FORBIDDEN", "You do not have write permission for this project's memories.", 403);
    }

    const input = updateMemorySchema.parse(req.body);
    assertSafeMemoryContent(input.title ?? existing.title, input.content ?? existing.content);

    const updated = await prisma.$transaction(async (tx) => {
      const nextVersion = existing.version + 1;
      const saved = await tx.projectMemory.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.content !== undefined ? { content: input.content } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
          ...(input.expiresAt !== undefined
            ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null }
            : {}),
          version: nextVersion,
        },
      });

      await tx.projectMemoryHistory.create({
        data: {
          memoryId: id,
          version: nextVersion,
          previousContent: existing.content,
          newContent: input.content ?? existing.content,
          changedById: req.principal!.userId,
          changeReason: input.changeReason ?? "Updated memory entry",
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: existing.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.memory.updated",
          resourceType: "project",
          resourceId: existing.projectId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { memoryId: id, version: nextVersion },
        },
      });

      return saved;
    });

    res.status(200).json({ memory: updated });
  });

  router.delete("/memories/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const existing = await prisma.projectMemory.findUnique({ where: { id } });
    if (!existing) {
      throw appError("NOT_FOUND", "Memory entry not found.", 404);
    }

    const resolved = await resolveProjectAccess(prisma, req.principal!.userId, existing.projectId);
    if (!resolved.canWrite) {
      throw appError("FORBIDDEN", "You do not have permission to delete this project's memories.", 403);
    }

    await prisma.$transaction(async (tx) => {
      await tx.projectMemory.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          workspaceId: existing.workspaceId,
          organizationId: resolved.workspaceAccess.organizationId,
          actorUserId: req.principal!.userId,
          action: "project.memory.deleted",
          resourceType: "project",
          resourceId: existing.projectId,
          correlationId: req.correlationId,
          ipAddress: req.ip || "unknown",
          metadataJson: { memoryId: id, title: existing.title },
        },
      });
    });

    res.status(204).send();
  });

  return router;
};
