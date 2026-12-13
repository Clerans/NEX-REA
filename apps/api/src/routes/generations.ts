import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { StreamBroker } from "@nexvision/conversations";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { PrismaConversationRepository } from "../conversations/prismaConversationRepository.js";
import { assertPermission, resolveWorkspaceAccess } from "../rbac/policy.js";
import { streamGenerationToSse } from "./conversations.js";

const uuidSchema = z.object({ id: z.string().uuid() });

export const createGenerationsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly repo: PrismaConversationRepository;
  readonly broker: StreamBroker;
}): Router => {
  const { prisma, authenticate, repo, broker } = params;
  const router = Router();

  router.use(authenticate);

  router.get("/:id/events", async (req, res) => {
    const { id } = uuidSchema.parse(req.params);
    const generation = await repo.getGenerationByIdUnscoped(id);
    if (!generation) {
      throw appError("NOT_FOUND", "Generation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, generation.workspaceId);
    assertPermission(access.permissions, "conversation:read");

    const lastEventHeader = req.headers["last-event-id"];
    const rawAfter =
      typeof lastEventHeader === "string"
        ? Number(lastEventHeader)
        : typeof req.query.afterSequence === "string"
          ? Number(req.query.afterSequence)
          : 0;
    const afterSequence = Number.isInteger(rawAfter) && rawAfter >= 0 ? rawAfter : 0;

    await streamGenerationToSse({
      res,
      repo,
      broker,
      generationId: generation.id,
      afterSequence,
      reqOnClose: (cb) => req.on("close", cb),
    });
  });

  router.post("/:id/stop", async (req, res) => {
    const { id } = uuidSchema.parse(req.params);
    const generation = await repo.getGenerationByIdUnscoped(id);
    if (!generation) {
      throw appError("NOT_FOUND", "Generation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, generation.workspaceId);
    assertPermission(access.permissions, "conversation:write");

    const signaled = await broker.abortGeneration(generation.id);
    if (!signaled && generation.status === "QUEUED") {
      await repo.finalizeGeneration({
        generationId: generation.id,
        assistantMessageId: generation.assistantMessageId,
        status: "STOPPED",
        messageStatus: "STOPPED",
        contentBlocks: [],
        textContent: "",
        providerSlug: generation.providerSlug,
        modelId: generation.modelId,
        finishReason: "cancelled",
      });
    }

    res.status(200).json({
      generationId: generation.id,
      abortSignaled: signaled,
      status: signaled ? "STOPPING" : generation.status,
    });
  });

  return router;
};
