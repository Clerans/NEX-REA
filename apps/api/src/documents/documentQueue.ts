import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import type { AppLogger } from "@nexvision/observability";
import {
  chunkExtractedPages,
  extractDocument,
  KnowledgeError,
  type DocumentChunkInput,
  type DocumentFormat,
  type ObjectStoragePort,
} from "@nexvision/knowledge";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";

export const DOCUMENT_QUEUE_NAME = "nexvision-document-ingestion";
export const WORKER_HEARTBEAT_KEY = "worker:documents:heartbeat";

export interface DocumentJobPayload {
  readonly documentId: string;
  readonly workspaceId: string;
  readonly attemptVersion: number;
  readonly correlationId?: string;
  readonly traceparent?: string;
}

export type ChunkIndexHook = (params: {
  readonly documentId: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly chunks: readonly {
    readonly id: string;
    readonly content: string;
  }[];
}) => Promise<void>;

export const createBullMqRedisConnection = (redisUrl: string, logger: AppLogger): Redis => {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.max(Math.min(Math.exp(times) * 100, 20_000), 1000),
  });
  client.on("error", (err) => {
    logger.error({ err }, "BullMQ Redis connection error");
  });
  return client;
};

export const createDocumentQueue = (connection: Redis): Queue<DocumentJobPayload> =>
  new Queue<DocumentJobPayload>(DOCUMENT_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
      removeOnComplete: { age: 3600, count: 500 },
      removeOnFail: { age: 86_400, count: 500 },
    },
  });

export async function enqueueDocumentIngestionJob(params: {
  readonly queue: Queue<DocumentJobPayload>;
  readonly prisma: PrismaClient;
  readonly documentId: string;
  readonly workspaceId: string;
  readonly attemptVersion: number;
  readonly correlationId?: string;
  readonly traceparent?: string;
}): Promise<string> {
  const jobKey = `doc:${params.documentId}:v${params.attemptVersion}`;
  const bullJobId = `doc-${params.documentId}-v${params.attemptVersion}`;

  await params.prisma.documentJob.upsert({
    where: { jobKey },
    create: {
      documentId: params.documentId,
      workspaceId: params.workspaceId,
      queueName: DOCUMENT_QUEUE_NAME,
      jobKey,
      bullJobId,
      status: "QUEUED",
      attemptsMade: 0,
      maxAttempts: 3,
      queuedAt: new Date(),
    },
    update: {
      status: "QUEUED",
      lastError: null,
      queuedAt: new Date(),
    },
  });

  await params.queue.add(
    "extract-and-index",
    {
      documentId: params.documentId,
      workspaceId: params.workspaceId,
      attemptVersion: params.attemptVersion,
      ...(params.correlationId ? { correlationId: params.correlationId } : {}),
      ...(params.traceparent ? { traceparent: params.traceparent } : {}),
    },
    { jobId: bullJobId },
  );

  return bullJobId;
}

const toSafeErrorMessage = (err: unknown): string => {
  if (err instanceof KnowledgeError) return err.message;
  if (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string") {
    return err.message.slice(0, 500);
  }
  return "Document processing failed.";
};

export async function processDocumentIngestionJob(params: {
  readonly prisma: PrismaClient;
  readonly storage: ObjectStoragePort;
  readonly logger: AppLogger;
  readonly job: Job<DocumentJobPayload>;
  readonly onIndexChunks?: ChunkIndexHook;
}): Promise<void> {
  const { prisma, storage, logger, job, onIndexChunks } = params;
  const { documentId, workspaceId, attemptVersion, correlationId } = job.data;
  const jobKey = `doc:${documentId}:v${attemptVersion}`;

  const doc = await prisma.projectDocument.findUnique({ where: { id: documentId } });
  if (!doc || doc.workspaceId !== workspaceId) {
    throw new UnrecoverableError("Document missing or workspace mismatch.");
  }

  // Idempotency guard: if already completed at this attempt version with chunks, do not duplicate
  if (doc.status === "COMPLETED" && doc.processingAttempt >= attemptVersion && doc.chunkCount > 0) {
    await prisma.documentJob.updateMany({
      where: { jobKey },
      data: { status: "COMPLETED", finishedAt: new Date() },
    });
    return;
  }

  if (!doc.storageKey) {
    const msg = "Document payload missing in object storage.";
    await prisma.projectDocument.update({
      where: { id: documentId },
      data: { status: "FAILED", errorMessage: msg },
    });
    await prisma.documentJob.updateMany({
      where: { jobKey },
      data: { status: "FAILED", lastError: msg, finishedAt: new Date() },
    });
    throw new UnrecoverableError(msg);
  }

  await prisma.$transaction([
    prisma.projectDocument.update({
      where: { id: documentId },
      data: { status: "PROCESSING", startedAt: new Date(), errorMessage: null },
    }),
    prisma.documentJob.updateMany({
      where: { jobKey },
      data: {
        status: "ACTIVE",
        startedAt: new Date(),
        attemptsMade: job.attemptsMade + 1,
      },
    }),
  ]);

  try {
    const buffer = await storage.getObject(doc.storageKey);
    const extracted = await extractDocument(buffer, doc.format as DocumentFormat);
    const chunks: DocumentChunkInput[] = chunkExtractedPages(extracted.pages);

    if (chunks.length === 0) {
      throw new KnowledgeError("VALIDATION_ERROR", "Document produced zero text chunks.", 422);
    }

    await prisma.projectDocument.update({
      where: { id: documentId },
      data: { status: "INDEXING" },
    });

    const createdChunks = await prisma.$transaction(async (tx) => {
      await tx.projectDocumentChunk.deleteMany({ where: { documentId } });
      await tx.projectDocumentChunk.createMany({
        data: chunks.map((c) => ({
          documentId,
          chunkIndex: c.chunkIndex,
          content: c.content,
          pageNumber: c.pageNumber,
          sectionTitle: c.sectionTitle,
          tokenEstimate: c.tokenEstimate,
        })),
      });

      const persisted = await tx.projectDocumentChunk.findMany({
        where: { documentId },
        orderBy: { chunkIndex: "asc" },
        select: { id: true, content: true },
      });

      return persisted;
    });

    // Update PostgreSQL full-text search vector column outside the chunk transaction if Stage 2 migration is applied
    await prisma.$executeRaw`
      UPDATE "project_document_chunks"
      SET "tsv" = to_tsvector('english', "content")
      WHERE "document_id" = ${documentId}::uuid
    `.catch(() => {
      // Column added in Stage 2 migration; safely ignored before Stage 2 runs
    });

    if (onIndexChunks) {
      try {
        await onIndexChunks({
          documentId,
          workspaceId,
          projectId: doc.projectId,
          chunks: createdChunks,
        });
      } catch (embedErr) {
        // Optional vector indexing must not fail text/FTS ingestion if provider lacks embeddings
        logger.warn(
          { documentId, workspaceId, err: toSafeErrorMessage(embedErr), correlationId },
          "vector_indexing_failed_fts_preserved",
        );
      }
    }

    await prisma.$transaction([
      prisma.projectDocument.update({
        where: { id: documentId },
        data: {
          status: "COMPLETED",
          extractedText: extracted.text,
          chunkCount: createdChunks.length,
          pageCount: extracted.metadata.pageCount,
          isScanned: Boolean(extracted.metadata.isScanned),
          metadataJson: extracted.metadata as unknown as Prisma.InputJsonValue,
          errorMessage: null,
          completedAt: new Date(),
        },
      }),
      prisma.documentJob.updateMany({
        where: { jobKey },
        data: {
          status: "COMPLETED",
          attemptsMade: job.attemptsMade + 1,
          lastError: null,
          finishedAt: new Date(),
        },
      }),
    ]);

    logger.info(
      { documentId, workspaceId, format: doc.format, chunks: createdChunks.length, correlationId },
      "document_ingestion_completed",
    );
  } catch (err) {
    const safeMsg = toSafeErrorMessage(err);
    const isScanned =
      err instanceof KnowledgeError && err.details?.isScanned === true;

    const maxAttempts = job.opts.attempts ?? 3;
    const isPermanent =
      err instanceof KnowledgeError || job.attemptsMade + 1 >= maxAttempts;

    if (isPermanent) {
      await prisma.$transaction([
        prisma.projectDocument.update({
          where: { id: documentId },
          data: {
            status: "FAILED",
            isScanned,
            errorMessage: safeMsg,
            completedAt: new Date(),
          },
        }),
        prisma.documentJob.updateMany({
          where: { jobKey },
          data: {
            status: "FAILED",
            attemptsMade: job.attemptsMade + 1,
            lastError: safeMsg,
            finishedAt: new Date(),
          },
        }),
      ]);
      logger.warn({ documentId, safeMsg, correlationId }, "document_ingestion_failed");
      if (err instanceof KnowledgeError) {
        throw new UnrecoverableError(safeMsg);
      }
    } else {
      await prisma.documentJob.updateMany({
        where: { jobKey },
        data: {
          attemptsMade: job.attemptsMade + 1,
          lastError: safeMsg,
        },
      });
    }
    throw err;
  }
}

export interface DocumentWorkerHandle {
  readonly worker: Worker<DocumentJobPayload>;
  readonly close: () => Promise<void>;
}

export const startDocumentWorker = (params: {
  readonly prisma: PrismaClient;
  readonly redisUrl: string;
  readonly storage: ObjectStoragePort;
  readonly logger: AppLogger;
  readonly concurrency?: number;
  readonly jobTimeoutMs?: number;
  readonly onIndexChunks?: ChunkIndexHook;
}): DocumentWorkerHandle => {
  const connection = createBullMqRedisConnection(params.redisUrl, params.logger);
  const heartbeatClient = createBullMqRedisConnection(params.redisUrl, params.logger);
  const jobTimeoutMs = params.jobTimeoutMs ?? 120_000;

  const worker = new Worker<DocumentJobPayload>(
    DOCUMENT_QUEUE_NAME,
    async (job) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          processDocumentIngestionJob({
            prisma: params.prisma,
            storage: params.storage,
            logger: params.logger,
            job,
            ...(params.onIndexChunks ? { onIndexChunks: params.onIndexChunks } : {}),
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new UnrecoverableError(`Document processing timed out after ${jobTimeoutMs}ms.`));
            }, jobTimeoutMs);
            timer.unref();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    {
      connection,
      concurrency: params.concurrency ?? 4,
      maxStalledCount: 2,
      lockDuration: 60_000,
      stalledInterval: 30_000,
    },
  );

  worker.on("failed", (job, err) => {
    params.logger.warn(
      { jobId: job?.id, documentId: job?.data?.documentId, err: err.message },
      "bullmq_document_job_failed",
    );
  });

  const beat = async () => {
    try {
      await heartbeatClient.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), "EX", 30);
    } catch {
      // Transient Redis heartbeat write failure handled on next tick
    }
  };
  void beat();
  const heartbeatTimer = setInterval(() => void beat(), 10_000);
  heartbeatTimer.unref();

  return {
    worker,
    close: async () => {
      clearInterval(heartbeatTimer);
      await worker.close();
      await Promise.allSettled([connection.quit(), heartbeatClient.quit()]);
    },
  };
};
