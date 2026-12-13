import type { AppLogger } from "@nexvision/observability";
import type { ContentBlock, NormalizedUsage, ProviderDispatchCredentials, ProviderSlug } from "@nexvision/providers";
import type { ModelRegistry, ModelRouter, RoutingCandidate, RoutingRequest } from "@nexvision/routing";
import { appError } from "@nexvision/shared";
import { buildThreadPath, toCanonicalMessages } from "./branching.js";
import type { MeteringService } from "./metering.js";
import type {
  ConversationRepository,
  GenerationEventRecord,
  GenerationRecord,
  MessageRecord,
} from "./ports.js";

export interface StreamBroker {
  registerAbortController(generationId: string, controller: AbortController): void;
  unregisterAbortController(generationId: string): void;
  abortGeneration(generationId: string): Promise<boolean>;
  publishEvent(generationId: string, event: GenerationEventRecord): Promise<void>;
  subscribe(
    generationId: string,
    onEvent: (event: GenerationEventRecord) => void,
    onDone: () => void,
  ): () => void;
}

export class InProcessStreamBroker implements StreamBroker {
  private readonly controllers = new Map<string, AbortController>();
  private readonly listeners = new Map<
    string,
    Set<{ onEvent: (ev: GenerationEventRecord) => void; onDone: () => void }>
  >();

  public registerAbortController(generationId: string, controller: AbortController): void {
    this.controllers.set(generationId, controller);
  }

  public unregisterAbortController(generationId: string): void {
    this.controllers.delete(generationId);
  }

  public async abortGeneration(generationId: string): Promise<boolean> {
    const ctrl = this.controllers.get(generationId);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  public async publishEvent(generationId: string, event: GenerationEventRecord): Promise<void> {
    const subs = this.listeners.get(generationId);
    if (!subs) return;
    for (const sub of subs) {
      sub.onEvent(event);
      if (
        event.eventType === "message.done" ||
        event.eventType === "generation.error" ||
        event.eventType === "generation.stopped"
      ) {
        sub.onDone();
      }
    }
  }

  public subscribe(
    generationId: string,
    onEvent: (event: GenerationEventRecord) => void,
    onDone: () => void,
  ): () => void {
    let set = this.listeners.get(generationId);
    if (!set) {
      set = new Set();
      this.listeners.set(generationId, set);
    }
    const entry = { onEvent, onDone };
    set.add(entry);
    return () => {
      set?.delete(entry);
      if (set && set.size === 0) {
        this.listeners.delete(generationId);
      }
    };
  }
}

export interface DispatchTurnParams {
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly conversationId: string;
  readonly branchId?: string;
  readonly userId: string;
  readonly idempotencyKey: string;
  readonly contentBlocks: readonly ContentBlock[];
  readonly editMessageId?: string;
  readonly regenerateFromUserMessageId?: string;
  readonly routing: RoutingRequest;
  readonly resolveCredentials: (candidate: RoutingCandidate) => Promise<ProviderDispatchCredentials>;
  readonly correlationId: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly thinkingBudgetTokens?: number;
  readonly ephemeralSystemContext?: string;
}

export class ConversationOrchestrator {
  constructor(
    private readonly repo: ConversationRepository,
    private readonly router: ModelRouter,
    private readonly registry: ModelRegistry,
    private readonly metering: MeteringService,
    private readonly broker: StreamBroker,
    private readonly logger: AppLogger,
  ) {}

  public async startTurnGeneration(params: DispatchTurnParams): Promise<{
    readonly generation: GenerationRecord;
    readonly deduplicated: boolean;
    readonly executionPromise: Promise<void> | null;
  }> {
    const conversation = await this.repo.getConversation(params.workspaceId, params.conversationId);
    if (!conversation) {
      throw appError("NOT_FOUND", "Conversation not found in this workspace.", 404);
    }

    const existing = await this.repo.findGenerationByIdempotency(params.workspaceId, params.idempotencyKey);
    if (existing) {
      return { generation: existing, deduplicated: true, executionPromise: null };
    }

    // Validate routing, organization model policy, and provider availability BEFORE persisting a turn or returning 202
    await this.router.selectCandidates(params.routing);

    let targetBranchId = params.branchId ?? conversation.activeBranchId;
    const branches = await this.repo.listBranches(conversation.id);
    if (!targetBranchId) {
      targetBranchId = branches[0]?.id ?? null;
    }
    if (!targetBranchId) {
      throw appError("INTERNAL_ERROR", "Conversation has no active branch.", 500);
    }

    const activeBranch = await this.repo.getBranch(conversation.id, targetBranchId);
    if (!activeBranch) {
      throw appError("NOT_FOUND", "Branch not found in conversation.", 404);
    }

    const allMessages = await this.repo.listMessages(conversation.id);
    let userMessageParentId = activeBranch.headMessageId;
    let reuseUserMessageId: string | undefined;
    let branchIdForTurn = activeBranch.id;

    if (params.editMessageId) {
      const targetMsg = allMessages.find((m) => m.id === params.editMessageId);
      if (!targetMsg || targetMsg.role !== "USER") {
        throw appError("NOT_FOUND", "Target user message to edit was not found.", 404);
      }
      userMessageParentId = targetMsg.parentId;
      const forked = await this.repo.createBranch({
        conversationId: conversation.id,
        name: `edit-${Date.now()}`,
        headMessageId: targetMsg.parentId,
        parentBranchId: activeBranch.id,
        forkFromMessageId: targetMsg.parentId,
        createdById: params.userId,
        setActive: true,
      });
      branchIdForTurn = forked.id;
    } else if (params.regenerateFromUserMessageId) {
      const targetUserMsg = allMessages.find((m) => m.id === params.regenerateFromUserMessageId);
      if (!targetUserMsg || targetUserMsg.role !== "USER") {
        throw appError("NOT_FOUND", "Target user message to regenerate was not found.", 404);
      }
      reuseUserMessageId = targetUserMsg.id;
      userMessageParentId = targetUserMsg.parentId;
      const forked = await this.repo.createBranch({
        conversationId: conversation.id,
        name: `regen-${Date.now()}`,
        headMessageId: targetUserMsg.id,
        parentBranchId: activeBranch.id,
        forkFromMessageId: targetUserMsg.id,
        createdById: params.userId,
        setActive: true,
      });
      branchIdForTurn = forked.id;
    }

    const userTextContent = params.contentBlocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    const { userMessage, assistantMessage, generation, deduplicated } =
      await this.repo.createTurnAndGeneration({
        workspaceId: params.workspaceId,
        conversationId: conversation.id,
        branchId: branchIdForTurn,
        requestedById: params.userId,
        idempotencyKey: params.idempotencyKey,
        userMessageParentId,
        userContentBlocks: params.contentBlocks,
        userTextContent,
        ...(params.editMessageId ? { isEdited: true } : {}),
        ...(reuseUserMessageId ? { reuseUserMessageId } : {}),
      });

    if (deduplicated) {
      return { generation, deduplicated: true, executionPromise: null };
    }

    const historyMessages: MessageRecord[] = reuseUserMessageId
      ? [...buildThreadPath(allMessages, reuseUserMessageId)]
      : [...buildThreadPath(allMessages, userMessageParentId), userMessage];

    const controller = new AbortController();
    this.broker.registerAbortController(generation.id, controller);

    // Run generation decoupled from any single HTTP request socket!
    const executionPromise = this.runGeneration({
      generation,
      conversationSystemPrompt: conversation.systemPrompt,
      assistantMessageId: assistantMessage.id,
      historyMessages,
      params,
      controller,
    }).finally(() => {
      this.broker.unregisterAbortController(generation.id);
    });

    return { generation, deduplicated: false, executionPromise };
  }

  private async runGeneration(ctx: {
    readonly generation: GenerationRecord;
    readonly conversationSystemPrompt: string | null;
    readonly assistantMessageId: string;
    readonly historyMessages: readonly MessageRecord[];
    readonly params: DispatchTurnParams;
    readonly controller: AbortController;
  }): Promise<void> {
    const { generation, assistantMessageId, params, controller } = ctx;
    let sequence = 0;
    let textAcc = "";
    let thinkingAcc = "";
    const toolUses: ContentBlock[] = [];
    let finalUsage: NormalizedUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    };
    let activeProvider: ProviderSlug | null = null;
    let activeModel: string | null = null;
    let activeCredentialId: string | null = null;

    const emit = async (eventType: string, payload: Record<string, unknown>) => {
      sequence += 1;
      const saved = await this.repo.appendGenerationEvent({
        generationId: generation.id,
        sequence,
        eventType,
        payload,
      });
      await this.broker.publishEvent(generation.id, saved);
    };

    try {
      const canonical = toCanonicalMessages(ctx.historyMessages);
      const effectiveSystemPrompt = [ctx.conversationSystemPrompt, params.ephemeralSystemContext]
        .filter((s): s is string => Boolean(s && s.trim()))
        .join("\n\n---\n\n");
      let finishReason = "stop";
      let errored = false;

      for await (const { candidate, event } of this.router.streamWithRouting({
        routing: params.routing,
        chatRequest: {
          ...(effectiveSystemPrompt ? { systemPrompt: effectiveSystemPrompt } : {}),
          messages: canonical,
          ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
          ...(params.maxTokens !== undefined ? { maxTokens: params.maxTokens } : {}),
          ...(params.thinkingBudgetTokens !== undefined
            ? { thinkingBudgetTokens: params.thinkingBudgetTokens }
            : {}),
        },
        resolveCredentials: params.resolveCredentials,
        signal: controller.signal,
      })) {
        if (!activeProvider) {
          activeProvider = candidate.provider;
          activeModel = candidate.modelId;
          activeCredentialId = candidate.credentialId;
          await this.repo.markGenerationStreaming({
            generationId: generation.id,
            assistantMessageId,
            providerSlug: candidate.provider,
            modelId: candidate.modelId,
            credentialId: candidate.credentialId,
          });
        }

        if (event.type === "response.start") {
          await emit("message.start", {
            generationId: generation.id,
            conversationId: generation.conversationId,
            userMessageId: generation.userMessageId,
            assistantMessageId,
            provider: event.provider,
            model: event.model,
          });
        } else if (event.type === "thinking.delta") {
          thinkingAcc += event.delta;
          await emit("thinking.delta", {
            generationId: generation.id,
            messageId: assistantMessageId,
            delta: event.delta,
          });
        } else if (event.type === "text.delta") {
          textAcc += event.delta;
          await emit("content.delta", {
            generationId: generation.id,
            messageId: assistantMessageId,
            delta: event.delta,
          });
        } else if (event.type === "tool_call.done") {
          toolUses.push({
            type: "tool_use",
            id: event.id,
            name: event.name,
            input: event.input,
          });
          await emit("tool.call", {
            generationId: generation.id,
            messageId: assistantMessageId,
            toolCallId: event.id,
            name: event.name,
            input: event.input,
          });
        } else if (event.type === "usage") {
          finalUsage = event.usage;
        } else if (event.type === "response.done") {
          finishReason = event.finishReason;
        } else if (event.type === "error") {
          errored = true;
          const partialBlocks: ContentBlock[] = [
            ...(thinkingAcc ? [{ type: "thinking" as const, thinking: thinkingAcc }] : []),
            ...(textAcc ? [{ type: "text" as const, text: textAcc }] : []),
            ...toolUses,
          ];
          await this.repo.finalizeGeneration({
            generationId: generation.id,
            assistantMessageId,
            status: "FAILED",
            messageStatus: "FAILED",
            contentBlocks: partialBlocks,
            textContent: textAcc,
            providerSlug: activeProvider,
            modelId: activeModel,
            finishReason: "error",
            errorCode: event.error.code,
            errorMessage: event.error.message,
          });
          await emit("generation.error", {
            generationId: generation.id,
            messageId: assistantMessageId,
            code: event.error.code,
            message: event.error.message,
            streamedAnyToken: event.streamedAnyToken,
          });
          return;
        }
      }

      if (errored) return;

      const blocks: ContentBlock[] = [
        ...(thinkingAcc ? [{ type: "thinking" as const, thinking: thinkingAcc }] : []),
        ...(textAcc ? [{ type: "text" as const, text: textAcc }] : []),
        ...toolUses,
      ];

      const wasCancelled = controller.signal.aborted || finishReason === "cancelled";

      if (activeProvider && activeModel) {
        const catalogEntry = this.registry.get(activeProvider, activeModel);
        const meteringRes = await this.metering.recordGenerationUsage({
          userId: params.userId,
          workspaceId: params.workspaceId,
          organizationId: params.organizationId,
          conversationId: generation.conversationId,
          generationId: generation.id,
          providerSlug: activeProvider,
          modelId: activeModel,
          usage: finalUsage,
          ...(catalogEntry?.pricingMicros ? { pricing: catalogEntry.pricingMicros } : {}),
          billingMetadata: {
            credentialId: activeCredentialId,
            correlationId: params.correlationId,
            finishReason,
          },
        });

        await emit("usage.recorded", {
          generationId: generation.id,
          provider: activeProvider,
          model: activeModel,
          inputTokens: finalUsage.inputTokens,
          outputTokens: finalUsage.outputTokens,
          cachedTokens: finalUsage.cachedInputTokens,
          reasoningTokens: finalUsage.reasoningTokens,
          estimatedCostPicoUsd: meteringRes.estimatedCostPicoUsd.toString(),
          estimatedCostUsd: meteringRes.formattedEstimatedUsd,
          providerCostPicoUsd: meteringRes.providerCostPicoUsd?.toString() ?? null,
          currency: "USD",
        });
      }

      await this.repo.finalizeGeneration({
        generationId: generation.id,
        assistantMessageId,
        status: wasCancelled ? "STOPPED" : "COMPLETED",
        messageStatus: wasCancelled ? "STOPPED" : "COMPLETED",
        contentBlocks: blocks,
        textContent: textAcc,
        providerSlug: activeProvider,
        modelId: activeModel,
        finishReason: wasCancelled ? "cancelled" : finishReason,
      });

      if (wasCancelled) {
        await emit("generation.stopped", {
          generationId: generation.id,
          messageId: assistantMessageId,
          finishReason: "cancelled",
        });
      } else {
        await emit("message.done", {
          generationId: generation.id,
          messageId: assistantMessageId,
          finishReason,
        });
      }
    } catch (err) {
      this.logger.error({ err, generationId: generation.id, correlationId: params.correlationId }, "generation_failed");
      const msg = err instanceof Error ? err.message : "Generation failed.";
      const code =
        typeof err === "object" && err !== null && "code" in err && typeof (err as { code: unknown }).code === "string"
          ? (err as { code: string }).code
          : "PROVIDER_ERROR";

      try {
        await this.repo.finalizeGeneration({
          generationId: generation.id,
          assistantMessageId,
          status: "FAILED",
          messageStatus: "FAILED",
          contentBlocks: textAcc ? [{ type: "text", text: textAcc }] : [],
          textContent: textAcc,
          providerSlug: activeProvider,
          modelId: activeModel,
          finishReason: "error",
          errorCode: code,
          errorMessage: msg,
        });
        await emit("generation.error", {
          generationId: generation.id,
          messageId: assistantMessageId,
          code,
          message: msg,
          streamedAnyToken: textAcc.length > 0 || thinkingAcc.length > 0,
        });
      } catch (persistErr) {
        this.logger.error({ err: persistErr, generationId: generation.id }, "generation_failure_persist_failed");
      }
    }
  }
}
