import { randomUUID } from "node:crypto";
import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import {
  buildThreadPath,
  formatSseEvent,
  type ConversationOrchestrator,
  type GenerationEventRecord,
  type StreamBroker,
} from "@nexvision/conversations";
import type { ContentBlock, ProviderSlug } from "@nexvision/providers";
import type { ModelRegistry, OrganizationModelPolicy, RoutingCandidate, RoutingRequest } from "@nexvision/routing";
import { assembleBoundedProjectContext, type ProjectMemoryEntry } from "@nexvision/memory";
import type { PrismaClient } from "../generated/prisma/client.js";
import { requireWorkspacePermission } from "../middleware/authorize.js";
import { assertPermission, resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { ProviderVaultService } from "../vault/providerVaultService.js";
import type { PrismaConversationRepository } from "../conversations/prismaConversationRepository.js";
import type { HybridRetrievalService } from "../knowledge/hybridRetrievalService.js";

const providerEnum = z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]);

const contentBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().min(1).max(200_000) }),
  z.object({
    type: z.literal("image"),
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("base64"), mediaType: z.string().min(1), data: z.string().min(1) }),
      z.object({ kind: z.literal("url"), url: z.string().url() }),
    ]),
  }),
  z.object({
    type: z.literal("tool_result"),
    toolUseId: z.string().min(1),
    content: z.string(),
    isError: z.boolean().optional(),
  }),
]);

const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(240).default("New Conversation"),
  systemPrompt: z.string().max(64_000).optional(),
  projectId: z.string().uuid().optional(),
});

const updateConversationSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  systemPrompt: z.string().max(64_000).nullable().optional(),
  isArchived: z.boolean().optional(),
});

const sendMessageSchema = z.object({
  content: z.string().min(1).max(200_000).optional(),
  contentBlocks: z.array(contentBlockSchema).min(1).optional(),
  attachedDocumentIds: z.array(z.string().uuid()).max(10).optional(),
  branchId: z.string().uuid().optional(),
  editMessageId: z.string().uuid().optional(),
  regenerateFromUserMessageId: z.string().uuid().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  mode: z.enum(["manual", "auto"]).default("manual"),
  provider: providerEnum.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  credentialId: z.string().uuid().optional(),
  strategy: z.enum(["balanced", "cost", "latency"]).default("balanced"),
  requirements: z
    .object({
      tools: z.boolean().optional(),
      vision: z.boolean().optional(),
      reasoning: z.boolean().optional(),
      jsonMode: z.boolean().optional(),
      minContextTokens: z.number().int().positive().optional(),
    })
    .optional(),
  fallbackCandidates: z
    .array(
      z.object({
        provider: providerEnum,
        modelId: z.string().min(1),
        credentialId: z.string().uuid().optional(),
      }),
    )
    .optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).max(200_000).optional(),
  thinkingBudgetTokens: z.number().int().min(1024).max(128_000).optional(),
});

const branchActionSchema = z.object({
  action: z.enum(["create", "switch"]),
  branchId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  forkFromMessageId: z.string().uuid().nullable().optional(),
});

const uuidIdSchema = z.object({ id: z.string().uuid() });

const isTerminalEventType = (eventType: string): boolean =>
  eventType === "message.done" || eventType === "generation.stopped" || eventType === "generation.error";

export const streamGenerationToSse = async (params: {
  readonly res: Response;
  readonly repo: PrismaConversationRepository;
  readonly broker: StreamBroker;
  readonly generationId: string;
  readonly afterSequence?: number;
  readonly reqOnClose: (cb: () => void) => void;
}): Promise<void> => {
  const { res, repo, broker, generationId } = params;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  let lastSentSeq = params.afterSequence ?? 0;
  let closed = false;
  let unsub: (() => void) | null = null;

  const writeEvent = (ev: GenerationEventRecord) => {
    if (closed || ev.sequence <= lastSentSeq) return;
    lastSentSeq = ev.sequence;
    res.write(formatSseEvent(ev.sequence, ev.eventType, ev.payload));
    if (isTerminalEventType(ev.eventType)) {
      closed = true;
      unsub?.();
      res.end();
    }
  };

  const pendingQueue: GenerationEventRecord[] = [];
  let replaying = true;

  unsub = broker.subscribe(
    generationId,
    (ev) => {
      if (replaying) {
        pendingQueue.push(ev);
      } else {
        writeEvent(ev);
      }
    },
    () => {
      if (!replaying && !closed) {
        closed = true;
        unsub?.();
        res.end();
      }
    },
  );

  params.reqOnClose(() => {
    closed = true;
    unsub?.();
  });

  const persisted = await repo.listGenerationEvents(generationId, lastSentSeq);
  for (const ev of persisted) {
    writeEvent(ev);
  }
  replaying = false;

  for (const ev of pendingQueue) {
    writeEvent(ev);
  }

  if (!closed) {
    const latestGen = await repo.getGenerationByIdUnscoped(generationId);
    if (
      latestGen &&
      (latestGen.status === "COMPLETED" || latestGen.status === "STOPPED" || latestGen.status === "FAILED")
    ) {
      // Catch any event persisted right before subscribe finished
      const tail = await repo.listGenerationEvents(generationId, lastSentSeq);
      for (const ev of tail) {
        writeEvent(ev);
      }
      if (!closed) {
        closed = true;
        unsub?.();
        res.end();
      }
    }
  }
};

export const createConversationsRouter = (params: {
  readonly prisma: PrismaClient;
  readonly authenticate: RequestHandler;
  readonly repo: PrismaConversationRepository;
  readonly orchestrator: ConversationOrchestrator;
  readonly broker: StreamBroker;
  readonly vaultService: ProviderVaultService;
  readonly modelRegistry?: ModelRegistry;
  readonly retrievalService?: HybridRetrievalService;
}): Router => {
  const {
    prisma,
    authenticate,
    repo,
    orchestrator,
    broker,
    vaultService,
    modelRegistry,
    retrievalService,
  } = params;
  const router = Router();

  router.use(authenticate);

  router.get(
    "/workspaces/:workspaceId/conversations",
    requireWorkspacePermission(prisma, "conversation:read"),
    async (req, res) => {
      const projectId =
        typeof req.query.projectId === "string" && z.string().uuid().safeParse(req.query.projectId).success
          ? req.query.projectId
          : undefined;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const conversations = await repo.listConversations(req.workspaceAccess!.workspaceId, {
        ...(projectId ? { projectId } : {}),
        ...(search ? { search } : {}),
      });
      res.status(200).json({ conversations });
    },
  );

  router.post(
    "/workspaces/:workspaceId/conversations",
    requireWorkspacePermission(prisma, "conversation:write"),
    async (req, res) => {
      const input = createConversationSchema.parse(req.body ?? {});
      let effectiveSystemPrompt = input.systemPrompt ?? null;
      if (input.projectId) {
        const project = await prisma.project.findFirst({
          where: { id: input.projectId, workspaceId: req.workspaceAccess!.workspaceId },
        });
        if (!project) {
          throw appError("NOT_FOUND", "Project not found in workspace.", 404);
        }
        if (effectiveSystemPrompt === null && project.instructions) {
          effectiveSystemPrompt = project.instructions;
        }
      }
      const created = await repo.createConversation({
        workspaceId: req.workspaceAccess!.workspaceId,
        projectId: input.projectId ?? null,
        createdById: req.principal!.userId,
        title: input.title,
        systemPrompt: effectiveSystemPrompt,
      });
      res.status(201).json(created);
    },
  );

  router.get("/conversations/:id", async (req, res) => {
    const { id } = uuidIdSchema.parse(req.params);
    const conv = await repo.getConversationByIdUnscoped(id);
    if (!conv) {
      throw appError("NOT_FOUND", "Conversation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, conv.workspaceId);
    assertPermission(access.permissions, "conversation:read");

    const [branches, messages] = await Promise.all([
      repo.listBranches(conv.id),
      repo.listMessages(conv.id),
    ]);
    const activeBranch = branches.find((b) => b.id === conv.activeBranchId) ?? branches[0] ?? null;
    const activeThread = activeBranch ? buildThreadPath(messages, activeBranch.headMessageId) : [];

    res.status(200).json({
      conversation: conv,
      branches,
      activeThread,
      allMessages: messages,
    });
  });

  router.patch("/conversations/:id", async (req, res) => {
    const { id } = uuidIdSchema.parse(req.params);
    const conv = await repo.getConversationByIdUnscoped(id);
    if (!conv) {
      throw appError("NOT_FOUND", "Conversation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, conv.workspaceId);
    assertPermission(access.permissions, "conversation:write");

    const input = updateConversationSchema.parse(req.body ?? {});
    const updated = await prisma.conversation.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
        ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {}),
      },
    });
    res.status(200).json({ conversation: updated });
  });

  router.get("/conversations/:id/export", async (req, res) => {
    const { id } = uuidIdSchema.parse(req.params);
    const conv = await repo.getConversationByIdUnscoped(id);
    if (!conv) {
      throw appError("NOT_FOUND", "Conversation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, conv.workspaceId);
    assertPermission(access.permissions, "conversation:read");

    const [branches, messages] = await Promise.all([
      repo.listBranches(conv.id),
      repo.listMessages(conv.id),
    ]);
    const activeBranch = branches.find((b) => b.id === conv.activeBranchId) ?? branches[0] ?? null;
    const thread = activeBranch ? buildThreadPath(messages, activeBranch.headMessageId) : [];
    const format = req.query.format === "markdown" ? "markdown" : "json";

    if (format === "markdown") {
      const mdLines = [
        `# ${conv.title}`,
        ``,
        `- Conversation ID: ${conv.id}`,
        `- Branch: ${activeBranch?.name ?? "main"}`,
        `- Exported At: ${new Date().toISOString()}`,
        ``,
        ...thread.flatMap((m) => [
          `## ${m.role}${m.modelId ? ` (${m.providerSlug}:${m.modelId})` : ""}`,
          ``,
          m.textContent,
          ``,
        ]),
      ];
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="conversation-${conv.id}.md"`);
      res.status(200).send(mdLines.join("\n"));
      return;
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="conversation-${conv.id}.json"`);
    res.status(200).json({
      exportedAt: new Date().toISOString(),
      conversation: conv,
      activeBranch,
      thread,
    });
  });

  router.post("/conversations/:id/branch", async (req, res) => {
    const { id } = uuidIdSchema.parse(req.params);
    const conv = await repo.getConversationByIdUnscoped(id);
    if (!conv) {
      throw appError("NOT_FOUND", "Conversation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, conv.workspaceId);
    assertPermission(access.permissions, "conversation:write");

    const input = branchActionSchema.parse(req.body);
    if (input.action === "switch") {
      if (!input.branchId) {
        throw appError("VALIDATION_ERROR", "branchId is required when action='switch'.", 400);
      }
      const target = await repo.getBranch(conv.id, input.branchId);
      if (!target) {
        throw appError("NOT_FOUND", "Branch not found in this conversation.", 404);
      }
      const updated = await repo.setActiveBranch(conv.id, target.id);
      res.status(200).json({ conversation: updated, activeBranch: target });
      return;
    }

    const branch = await repo.createBranch({
      conversationId: conv.id,
      name: input.name ?? `branch-${Date.now()}`,
      headMessageId: input.forkFromMessageId ?? null,
      parentBranchId: conv.activeBranchId,
      forkFromMessageId: input.forkFromMessageId ?? null,
      createdById: req.principal!.userId,
      setActive: true,
    });
    res.status(201).json({ branch });
  });

  router.post("/conversations/:id/messages", async (req, res) => {
    const { id } = uuidIdSchema.parse(req.params);
    const conv = await repo.getConversationByIdUnscoped(id);
    if (!conv) {
      throw appError("NOT_FOUND", "Conversation not found.", 404);
    }
    const access = await resolveWorkspaceAccess(prisma, req.principal!.userId, conv.workspaceId);
    assertPermission(access.permissions, "conversation:write");

    const input = sendMessageSchema.parse(req.body);
    let contentBlocks: ContentBlock[] = input.contentBlocks
      ? (input.contentBlocks as ContentBlock[])
      : input.content
        ? [{ type: "text", text: input.content }]
        : [];
    if (contentBlocks.length === 0 && !input.regenerateFromUserMessageId) {
      throw appError("VALIDATION_ERROR", "Provide either content or contentBlocks.", 400);
    }

    // Ground turn in authorized project memories + hybrid retrieved citations + explicitly attached docs
    const userPromptText = contentBlocks
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    const contextSections: string[] = [];

    if (conv.projectId && contentBlocks.length > 0 && !input.regenerateFromUserMessageId) {
      const projAccess = await resolveProjectAccess(prisma, req.principal!.userId, conv.projectId);
      const now = new Date();
      const [memories, retrievalResult] = await Promise.all([
        prisma.projectMemory.findMany({
          where: {
            projectId: conv.projectId,
            status: "APPROVED",
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          orderBy: { updatedAt: "desc" },
          take: 25,
        }),
        retrievalService && userPromptText.trim()
          ? retrievalService.searchWorkspaceKnowledge({
              workspaceId: conv.workspaceId,
              userId: req.principal!.userId,
              query: userPromptText.trim(),
              projectId: conv.projectId,
              limit: 4,
            })
          : Promise.resolve(null),
      ]);

      const assembled = assembleBoundedProjectContext({
        projectName: projAccess.project.name,
        instructions: projAccess.project.instructions,
        memories: memories as unknown as ProjectMemoryEntry[],
        citations: retrievalResult?.citations ?? [],
        maxTokenBudget: 2400,
        now,
      });

      if (assembled.contextPromptText) {
        contextSections.push(assembled.contextPromptText);
      }
    }

    // Ground turn in explicitly attached indexed workspace/project documents when supplied
    if (input.attachedDocumentIds && input.attachedDocumentIds.length > 0 && contentBlocks.length > 0) {
      const docs = await prisma.projectDocument.findMany({
        where: {
          id: { in: input.attachedDocumentIds },
          workspaceId: conv.workspaceId,
          status: { in: ["READY", "COMPLETED"] },
        },
        include: {
          chunks: { orderBy: { chunkIndex: "asc" }, take: 4 },
        },
      });
      if (docs.length !== input.attachedDocumentIds.length) {
        throw appError("FORBIDDEN", "One or more attached documents are unavailable in this workspace.", 403);
      }
      const docBlockText = docs
        .map(
          (d) =>
            `[Attached Document Citation: ${d.filename} | id=${d.id}]\n` +
            d.chunks
              .map(
                (c) =>
                  `[Chunk ${c.chunkIndex + 1}${c.pageNumber ? ` · Page ${c.pageNumber}` : ""}] ${c.content}`,
              )
              .join("\n\n"),
        )
        .join("\n\n---\n\n");
      contextSections.push(docBlockText);
    }

    const ephemeralSystemContext =
      contextSections.length > 0 ? contextSections.join("\n\n---\n\n") : undefined;

    const headerIdem = req.headers["idempotency-key"];
    const idempotencyKey =
      (typeof headerIdem === "string" && headerIdem.trim()) ||
      input.idempotencyKey ||
      randomUUID();

    // Load workspace enabled credentials and model preferences/policies
    const [credentials, pref] = await Promise.all([
      prisma.providerCredential.findMany({
        where: { workspaceId: conv.workspaceId, isEnabled: true },
        include: { provider: true },
      }),
      prisma.modelPreference.findFirst({
        where: {
          workspaceId: conv.workspaceId,
          OR: [{ userId: req.principal!.userId }, { userId: null }],
        },
        orderBy: { userId: "desc" },
      }),
    ]);

    const credByProvider = new Map<ProviderSlug, string>();
    const availableCredentials: RoutingCandidate[] = [];
    const catalog = modelRegistry?.listAll() ?? [];
    for (const c of credentials) {
      const slug = c.provider.slug as ProviderSlug;
      if (!credByProvider.has(slug)) {
        credByProvider.set(slug, c.id);
      }
      if (pref?.preferredProvider === slug && pref.preferredModel) {
        availableCredentials.push({ provider: slug, modelId: pref.preferredModel, credentialId: c.id });
      }
      for (const m of catalog) {
        if (m.provider === slug) {
          availableCredentials.push({ provider: slug, modelId: m.modelId, credentialId: c.id });
        }
      }
    }

    const resolveCredentialId = (provider: ProviderSlug, explicit?: string): string => {
      if (explicit) {
        const owns = credentials.some((c) => c.id === explicit && c.provider.slug === provider);
        if (!owns) {
          throw appError("FORBIDDEN", "Credential does not belong to this workspace/provider.", 403);
        }
        return explicit;
      }
      const found = credByProvider.get(provider);
      if (!found) {
        throw appError("VALIDATION_ERROR", `No enabled credential configured for provider '${provider}'.`, 400);
      }
      return found;
    };

    const orgPolicy = (pref?.orgPolicyJson as OrganizationModelPolicy | null | undefined) ?? undefined;

    let routing: RoutingRequest;
    if (input.mode === "manual") {
      const chosenProvider = input.provider ?? (pref?.preferredProvider as ProviderSlug | undefined);
      const chosenModel = input.model ?? pref?.preferredModel ?? undefined;
      if (!chosenProvider || !chosenModel) {
        throw appError("VALIDATION_ERROR", "Manual mode requires provider and model.", 400);
      }
      const primaryCredId = resolveCredentialId(chosenProvider, input.credentialId);
      const fallbackCandidates: RoutingCandidate[] = [];
      for (const fb of input.fallbackCandidates ?? []) {
        const fbCred = fb.credentialId ?? credByProvider.get(fb.provider);
        if (fbCred) {
          fallbackCandidates.push({
            provider: fb.provider,
            modelId: fb.modelId,
            credentialId: fbCred,
          });
        }
      }
      routing = {
        mode: "manual",
        primary: { provider: chosenProvider, modelId: chosenModel, credentialId: primaryCredId },
        fallbackCandidates,
        availableCredentials,
        ...(orgPolicy ? { organizationPolicy: orgPolicy } : {}),
      };
    } else {
      const autoCandidates: RoutingCandidate[] = [];
      for (const fb of input.fallbackCandidates ?? []) {
        const fbCred = fb.credentialId ?? credByProvider.get(fb.provider);
        if (fbCred) {
          autoCandidates.push({ provider: fb.provider, modelId: fb.modelId, credentialId: fbCred });
        }
      }
      const cleanReqs = input.requirements
        ? {
            ...(input.requirements.tools !== undefined ? { tools: input.requirements.tools } : {}),
            ...(input.requirements.vision !== undefined ? { vision: input.requirements.vision } : {}),
            ...(input.requirements.reasoning !== undefined ? { reasoning: input.requirements.reasoning } : {}),
            ...(input.requirements.jsonMode !== undefined ? { jsonMode: input.requirements.jsonMode } : {}),
            ...(input.requirements.minContextTokens !== undefined
              ? { minContextTokens: input.requirements.minContextTokens }
              : {}),
          }
        : undefined;
      routing = {
        mode: "auto",
        strategy: input.strategy,
        availableCredentials: autoCandidates.length > 0 ? autoCandidates : availableCredentials,
        ...(cleanReqs ? { requirements: cleanReqs } : {}),
        ...(orgPolicy ? { organizationPolicy: orgPolicy } : {}),
      };
    }

    const { generation, deduplicated, executionPromise } = await orchestrator.startTurnGeneration({
      workspaceId: conv.workspaceId,
      organizationId: access.organizationId,
      conversationId: conv.id,
      ...(input.branchId ? { branchId: input.branchId } : {}),
      userId: req.principal!.userId,
      idempotencyKey,
      contentBlocks,
      ...(input.editMessageId ? { editMessageId: input.editMessageId } : {}),
      ...(input.regenerateFromUserMessageId
        ? { regenerateFromUserMessageId: input.regenerateFromUserMessageId }
        : {}),
      routing,
      resolveCredentials: async (candidate) => {
        const decrypted = await vaultService.decryptCredentialForDispatch(
          conv.workspaceId,
          candidate.credentialId,
        );
        return {
          provider: candidate.provider,
          apiKey: decrypted.apiKey,
          baseUrl: decrypted.baseUrl ?? "",
        };
      },
      correlationId: req.correlationId,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.thinkingBudgetTokens !== undefined
        ? { thinkingBudgetTokens: input.thinkingBudgetTokens }
        : {}),
      ...(ephemeralSystemContext ? { ephemeralSystemContext } : {}),
    });

    if (executionPromise) {
      void executionPromise;
    }

    const acceptsSse =
      req.headers.accept?.includes("text/event-stream") || req.query.stream === "true";

    if (!acceptsSse) {
      res.status(deduplicated ? 200 : 202).json({
        generationId: generation.id,
        conversationId: generation.conversationId,
        userMessageId: generation.userMessageId,
        assistantMessageId: generation.assistantMessageId,
        status: generation.status,
        deduplicated,
      });
      return;
    }

    await streamGenerationToSse({
      res,
      repo,
      broker,
      generationId: generation.id,
      reqOnClose: (cb) => req.on("close", cb),
    });
  });

  return router;
};
