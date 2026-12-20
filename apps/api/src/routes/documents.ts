import { createHash, randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import type { Queue } from "bullmq";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import {
  MAX_DOCUMENT_UPLOAD_BYTES,
  SUPPORTED_DOCUMENT_EXTENSIONS,
  validateDocumentContentAndMime,
  type ObjectStoragePort,
} from "@nexvision/knowledge";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import { assertPermission, resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";
import { enqueueDocumentIngestionJob, type DocumentJobPayload } from "../documents/documentQueue.js";
import type { HybridRetrievalService } from "../knowledge/hybridRetrievalService.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const searchDocumentsSchema = z.object({
  query: z.string().trim().min(1).max(500),
  projectId: z.string().uuid().optional(),
  documentIds: z.array(z.string().uuid()).max(20).optional(),
  limit: z.number().int().min(1).max(20).default(6),
  minScore: z.number().min(0).max(1).optional(),
});

const reindexDocumentsSchema = z.object({
  projectId: z.string().uuid().optional(),
  provider: z.enum(["openai", "gemini", "ollama"]).optional(),
  model: z.string().trim().min(1).max(160).optional(),
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_UPLOAD_BYTES, files: 1 },
});

export const createDocumentsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly queue: Queue<DocumentJobPayload>;
  readonly storage: ObjectStoragePort;
  readonly retrievalService: HybridRetrievalService;
  readonly usageQuotaService?: UsageQuotaService;
}): Router => {
  const { prisma, authenticate, queue, storage, retrievalService, usageQuotaService } = params;
  const router = Router();

  router.use(authenticate);

  router.get(
    "/workspaces/:workspaceId/documents",
    requireWorkspacePermission(prisma, "project:read"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const projectId =
        typeof req.query.projectId === "string" && z.string().uuid().safeParse(req.query.projectId).success
          ? req.query.projectId
          : undefined;

      if (projectId) {
        await resolveProjectAccess(prisma, req.principal!.userId, projectId);
      }

      const documents = await prisma.projectDocument.findMany({
        where: {
          workspaceId,
          ...(projectId ? { projectId } : {}),
        },
        select: {
          id: true,
          workspaceId: true,
          projectId: true,
          uploadedById: true,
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
      });

      res.status(200).json({
        documents,
        supportedExtensions: Array.from(SUPPORTED_DOCUMENT_EXTENSIONS),
        maxBytes: MAX_DOCUMENT_UPLOAD_BYTES,
      });
    },
  );

  router.post(
    "/workspaces/:workspaceId/documents",
    requireWorkspacePermission(prisma, "project:write"),
    upload.single("file"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const userId = req.principal!.userId;
      const rawProjectId =
        typeof req.body?.projectId === "string" && req.body.projectId.trim()
          ? req.body.projectId.trim()
          : undefined;

      if (rawProjectId) {
        const parsedId = z.string().uuid().parse(rawProjectId);
        const projAccess = await resolveProjectAccess(prisma, userId, parsedId);
        if (projAccess.project.workspaceId !== workspaceId) {
          throw appError("FORBIDDEN", "Project does not belong to this workspace.", 403);
        }
        if (!projAccess.canWrite) {
          throw appError("FORBIDDEN", "You do not have write permission for this project.", 403);
        }
      }

      const file = req.file;
      if (!file) {
        throw appError("VALIDATION_ERROR", "No file uploaded. Attach multipart field 'file'.", 400);
      }

      const validated = validateDocumentContentAndMime({
        originalFilename: file.originalname,
        declaredMimeType: file.mimetype || "",
        buffer: file.buffer,
      });

      const docId = randomUUID();
      const sha256 = createHash("sha256").update(file.buffer).digest("hex");
      const storageKey = `${workspaceId}/${docId}-${validated.safeFilename}`;

      const orgId = req.workspaceAccess!.organizationId;
      let reservationId: string | null = null;
      if (usageQuotaService && orgId) {
        const reserved = await usageQuotaService.reserveQuota({
          organizationId: orgId,
          workspaceId,
          userId,
          resourceType: "DOCUMENT_STORAGE",
          unit: "BYTE",
          requestedQuantity: BigInt(file.size),
          idempotencyKey: `doc:upload:${docId}`,
        });
        reservationId = reserved.reservationId;
      }

      try {
        await storage.putObject({ key: storageKey, body: file.buffer });
      } catch (storageErr) {
        if (usageQuotaService && reservationId) {
          await usageQuotaService.releaseQuota(reservationId).catch(() => undefined);
        }
        throw storageErr;
      }

      let created;
      try {
        created = await prisma.$transaction(async (tx) => {
          const doc = await tx.projectDocument.create({
            data: {
              id: docId,
              workspaceId,
              projectId: rawProjectId ?? null,
              uploadedById: userId,
              filename: validated.safeFilename,
              mimeType: validated.normalizedMimeType,
              format: validated.format,
              storageKey,
              byteSize: file.size,
              sha256,
              status: "QUEUED",
              processingAttempt: 1,
              queuedAt: new Date(),
            },
            select: {
              id: true,
              workspaceId: true,
              projectId: true,
              uploadedById: true,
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
          });

          await tx.auditLog.create({
            data: {
              workspaceId,
              organizationId: req.workspaceAccess!.organizationId,
              actorUserId: userId,
              action: "document.uploaded",
              resourceType: rawProjectId ? "project" : "document",
              resourceId: rawProjectId ?? doc.id,
              correlationId: req.correlationId,
              ipAddress: req.ip || "unknown",
              metadataJson: {
                documentId: doc.id,
                filename: validated.safeFilename,
                format: validated.format,
              },
            },
          });

          return doc;
        });

        await enqueueDocumentIngestionJob({
          queue,
          prisma,
          documentId: created.id,
          workspaceId,
          attemptVersion: 1,
          correlationId: req.correlationId,
        });
        if (usageQuotaService && orgId && reservationId) {
          await usageQuotaService.commitQuota(reservationId, {
            organizationId: orgId,
            workspaceId,
            userId,
            actorType: "USER",
            actorId: userId,
            operationId: created.id,
            idempotencyKey: `doc:upload:${created.id}`,
            resourceType: "DOCUMENT_STORAGE",
            operation: "document.upload",
            quantity: BigInt(file.size),
            unit: "BYTE",
            estimatedCostPicoUsd: 0n,
            estimatedCostMinor: 0n,
            currency: "USD",
            isBillable: true,
            metadata: {
              filename: validated.safeFilename,
              format: validated.format,
            },
          });
        }
      } catch (err) {
        if (usageQuotaService && reservationId) {
          await usageQuotaService.releaseQuota(reservationId).catch(() => undefined);
        }
        await storage.deleteObject(storageKey).catch(() => undefined);
        throw err;
      }

      res.status(201).json({ document: created });
    },
  );

  router.get("/documents/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const doc = await prisma.projectDocument.findUnique({ where: { id } });
    if (!doc) {
      throw appError("NOT_FOUND", "Document not found.", 404);
    }

    const access = doc.projectId
      ? (await resolveProjectAccess(prisma, req.principal!.userId, doc.projectId)).workspaceAccess
      : await resolveWorkspaceAccess(prisma, req.principal!.userId, doc.workspaceId);
    assertPermission(access.permissions, "project:read");

    const [chunks, jobs] = await Promise.all([
      prisma.projectDocumentChunk.findMany({
        where: { documentId: id },
        orderBy: { chunkIndex: "asc" },
      }),
      prisma.documentJob.findMany({
        where: { documentId: id },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
    ]);

    const { storageKey: _redactedStorageKey, ...safeDoc } = doc;
    res.status(200).json({ document: safeDoc, chunks, jobs });
  });

  router.get("/documents/:id/status", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const doc = await prisma.projectDocument.findUnique({
      where: { id },
      select: {
        id: true,
        workspaceId: true,
        projectId: true,
        filename: true,
        format: true,
        mimeType: true,
        byteSize: true,
        status: true,
        chunkCount: true,
        pageCount: true,
        isScanned: true,
        metadataJson: true,
        errorMessage: true,
        processingAttempt: true,
        queuedAt: true,
        startedAt: true,
        completedAt: true,
      },
    });
    if (!doc) {
      throw appError("NOT_FOUND", "Document not found.", 404);
    }

    const access = doc.projectId
      ? (await resolveProjectAccess(prisma, req.principal!.userId, doc.projectId)).workspaceAccess
      : await resolveWorkspaceAccess(prisma, req.principal!.userId, doc.workspaceId);
    assertPermission(access.permissions, "project:read");

    const latestJob = await prisma.documentJob.findFirst({
      where: { documentId: id },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ status: doc, latestJob });
  });

  router.post("/documents/:id/reprocess", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const doc = await prisma.projectDocument.findUnique({ where: { id } });
    if (!doc) {
      throw appError("NOT_FOUND", "Document not found.", 404);
    }

    let orgId: string | null = null;
    if (doc.projectId) {
      const projAccess = await resolveProjectAccess(prisma, req.principal!.userId, doc.projectId);
      orgId = projAccess.workspaceAccess.organizationId;
      if (!projAccess.canWrite) {
        throw appError("FORBIDDEN", "You do not have permission to reprocess documents in this project.", 403);
      }
    } else {
      const wsAccess = await resolveWorkspaceAccess(prisma, req.principal!.userId, doc.workspaceId);
      orgId = wsAccess.organizationId;
      assertPermission(wsAccess.permissions, "project:write");
    }

    if (!doc.storageKey || !(await storage.exists(doc.storageKey))) {
      throw appError("VALIDATION_ERROR", "Original uploaded payload is unavailable for reprocessing.", 400);
    }

    const nextAttempt = doc.processingAttempt + 1;
    const updated = await prisma.projectDocument.update({
      where: { id },
      data: {
        status: "QUEUED",
        errorMessage: null,
        processingAttempt: nextAttempt,
        queuedAt: new Date(),
        startedAt: null,
        completedAt: null,
      },
      select: {
        id: true,
        workspaceId: true,
        projectId: true,
        filename: true,
        format: true,
        status: true,
        processingAttempt: true,
        queuedAt: true,
      },
    });

    await prisma.auditLog.create({
      data: {
        workspaceId: doc.workspaceId,
        organizationId: orgId,
        actorUserId: req.principal!.userId,
        action: "document.reprocess_queued",
        resourceType: doc.projectId ? "project" : "document",
        resourceId: doc.projectId ?? id,
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
        metadataJson: { documentId: id, attempt: nextAttempt },
      },
    });

    await enqueueDocumentIngestionJob({
      queue,
      prisma,
      documentId: id,
      workspaceId: doc.workspaceId,
      attemptVersion: nextAttempt,
      correlationId: req.correlationId,
    });

    res.status(202).json({ document: updated });
  });

  router.post(
    "/workspaces/:workspaceId/documents/search",
    requireWorkspacePermission(prisma, "project:read"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const input = searchDocumentsSchema.parse(req.body);
      const result = await retrievalService.searchWorkspaceKnowledge({
        workspaceId,
        userId: req.principal!.userId,
        query: input.query,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.documentIds ? { documentIds: input.documentIds } : {}),
        limit: input.limit,
        ...(input.minScore !== undefined ? { minScore: input.minScore } : {}),
      });

      res.status(200).json(result);
    },
  );

  router.post(
    "/workspaces/:workspaceId/documents/reindex",
    requireWorkspacePermission(prisma, "project:write"),
    async (req, res) => {
      const workspaceId = req.workspaceAccess!.workspaceId;
      const input = reindexDocumentsSchema.parse(req.body ?? {});
      if (input.projectId) {
        const projAccess = await resolveProjectAccess(prisma, req.principal!.userId, input.projectId);
        if (projAccess.project.workspaceId !== workspaceId || !projAccess.canWrite) {
          throw appError("FORBIDDEN", "You do not have write permission for this project.", 403);
        }
      }

      const docs = await prisma.projectDocument.findMany({
        where: {
          workspaceId,
          status: { in: ["READY", "COMPLETED"] },
          ...(input.projectId ? { projectId: input.projectId } : {}),
        },
        include: {
          chunks: { orderBy: { chunkIndex: "asc" }, select: { id: true, content: true } },
        },
      });

      let documentsReindexed = 0;
      let chunksIndexed = 0;
      let usedModel: string | null = null;
      let dimensions: number | null = null;

      for (const doc of docs) {
        const resIdx = await retrievalService.indexDocumentEmbeddings({
          documentId: doc.id,
          workspaceId,
          projectId: doc.projectId,
          chunks: doc.chunks,
          ...(input.provider ? { providerOverride: input.provider } : {}),
          ...(input.model ? { modelOverride: input.model } : {}),
        });
        if (resIdx.indexedCount > 0) {
          documentsReindexed += 1;
          chunksIndexed += resIdx.indexedCount;
          usedModel = resIdx.model;
          dimensions = resIdx.dimensions;
        }
      }

      res.status(200).json({
        documentsScanned: docs.length,
        documentsReindexed,
        chunksIndexed,
        embeddingModel: usedModel,
        dimensions,
      });
    },
  );

  router.delete("/documents/:id", async (req, res) => {
    const { id } = uuidParamSchema.parse(req.params);
    const doc = await prisma.projectDocument.findUnique({ where: { id } });
    if (!doc) {
      throw appError("NOT_FOUND", "Document not found.", 404);
    }

    let orgId: string | null = null;
    if (doc.projectId) {
      const projAccess = await resolveProjectAccess(prisma, req.principal!.userId, doc.projectId);
      orgId = projAccess.workspaceAccess.organizationId;
      if (!projAccess.canWrite) {
        throw appError("FORBIDDEN", "You do not have permission to remove documents in this project.", 403);
      }
    } else {
      const wsAccess = await resolveWorkspaceAccess(prisma, req.principal!.userId, doc.workspaceId);
      orgId = wsAccess.organizationId;
      assertPermission(wsAccess.permissions, "project:write");
    }

    await prisma.$transaction([
      prisma.projectMemory.deleteMany({ where: { sourceDocumentId: id } }),
      prisma.projectDocument.delete({ where: { id } }),
    ]);
    if (doc.storageKey) {
      await storage.deleteObject(doc.storageKey).catch(() => undefined);
    }

    if (usageQuotaService && orgId && doc.byteSize > 0) {
      await usageQuotaService.recordUsageAdjustment({
        organizationId: orgId,
        resourceType: "DOCUMENT_STORAGE",
        quantityDelta: -BigInt(doc.byteSize),
        reason: `Document deleted: ${doc.filename}`,
        createdById: req.principal!.userId,
        idempotencyKey: `doc:delete:${doc.id}`,
      });
    }

    await prisma.auditLog.create({
      data: {
        workspaceId: doc.workspaceId,
        organizationId: orgId,
        actorUserId: req.principal!.userId,
        action: "document.deleted",
        resourceType: doc.projectId ? "project" : "document",
        resourceId: doc.projectId ?? id,
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
        metadataJson: { documentId: id, filename: doc.filename },
      },
    });

    res.status(204).send();
  });

  return router;
};
