import type { ContentBlock, ProviderSlug } from "@nexvision/providers";

export type MessageRoleType = "SYSTEM" | "USER" | "ASSISTANT" | "TOOL";
export type MessageStatusType = "PENDING" | "STREAMING" | "COMPLETED" | "STOPPED" | "FAILED";
export type GenerationStatusType = "QUEUED" | "STREAMING" | "COMPLETED" | "STOPPED" | "FAILED";

export interface ConversationRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly createdById: string;
  readonly title: string;
  readonly systemPrompt: string | null;
  readonly activeBranchId: string | null;
  readonly isArchived: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BranchRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly name: string;
  readonly headMessageId: string | null;
  readonly parentBranchId: string | null;
  readonly forkFromMessageId: string | null;
  readonly createdById: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MessageRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly branchId: string | null;
  readonly parentId: string | null;
  readonly sequenceNumber: number;
  readonly role: MessageRoleType;
  readonly status: MessageStatusType;
  readonly contentBlocks: readonly ContentBlock[];
  readonly textContent: string;
  readonly providerSlug: string | null;
  readonly modelId: string | null;
  readonly finishReason: string | null;
  readonly isEdited: boolean;
  readonly createdById: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface GenerationRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly conversationId: string;
  readonly branchId: string | null;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly requestedById: string;
  readonly idempotencyKey: string;
  readonly status: GenerationStatusType;
  readonly providerSlug: string | null;
  readonly modelId: string | null;
  readonly credentialId: string | null;
  readonly finishReason: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
}

export interface GenerationEventRecord {
  readonly id: string;
  readonly generationId: string;
  readonly sequence: number;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface CreateTurnInput {
  readonly workspaceId: string;
  readonly conversationId: string;
  readonly branchId: string;
  readonly requestedById: string;
  readonly idempotencyKey: string;
  readonly userMessageParentId: string | null;
  readonly userContentBlocks: readonly ContentBlock[];
  readonly userTextContent: string;
  readonly isEdited?: boolean;
  readonly reuseUserMessageId?: string;
}

export interface ConversationRepository {
  createConversation(input: {
    readonly workspaceId: string;
    readonly createdById: string;
    readonly title: string;
    readonly systemPrompt?: string | null;
  }): Promise<{ readonly conversation: ConversationRecord; readonly mainBranch: BranchRecord }>;

  getConversation(workspaceId: string, conversationId: string): Promise<ConversationRecord | null>;
  listConversations(workspaceId: string): Promise<readonly ConversationRecord[]>;
  listBranches(conversationId: string): Promise<readonly BranchRecord[]>;
  getBranch(conversationId: string, branchId: string): Promise<BranchRecord | null>;
  listMessages(conversationId: string): Promise<readonly MessageRecord[]>;

  createBranch(input: {
    readonly conversationId: string;
    readonly name: string;
    readonly headMessageId: string | null;
    readonly parentBranchId: string | null;
    readonly forkFromMessageId: string | null;
    readonly createdById: string;
    readonly setActive?: boolean;
  }): Promise<BranchRecord>;

  setActiveBranch(conversationId: string, branchId: string): Promise<ConversationRecord>;

  findGenerationByIdempotency(workspaceId: string, idempotencyKey: string): Promise<GenerationRecord | null>;
  getGeneration(workspaceId: string, generationId: string): Promise<GenerationRecord | null>;

  createTurnAndGeneration(input: CreateTurnInput): Promise<{
    readonly userMessage: MessageRecord;
    readonly assistantMessage: MessageRecord;
    readonly generation: GenerationRecord;
    readonly deduplicated: boolean;
  }>;

  markGenerationStreaming(params: {
    readonly generationId: string;
    readonly assistantMessageId: string;
    readonly providerSlug: ProviderSlug;
    readonly modelId: string;
    readonly credentialId: string;
  }): Promise<void>;

  appendGenerationEvent(params: {
    readonly generationId: string;
    readonly sequence: number;
    readonly eventType: string;
    readonly payload: Record<string, unknown>;
  }): Promise<GenerationEventRecord>;

  listGenerationEvents(generationId: string, afterSequence?: number): Promise<readonly GenerationEventRecord[]>;

  finalizeGeneration(params: {
    readonly generationId: string;
    readonly assistantMessageId: string;
    readonly status: "COMPLETED" | "STOPPED" | "FAILED";
    readonly messageStatus: "COMPLETED" | "STOPPED" | "FAILED";
    readonly contentBlocks: readonly ContentBlock[];
    readonly textContent: string;
    readonly providerSlug: string | null;
    readonly modelId: string | null;
    readonly finishReason: string | null;
    readonly errorCode?: string | null;
    readonly errorMessage?: string | null;
  }): Promise<void>;
}

export interface BillingUsageInsert {
  readonly userId: string;
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly conversationId: string;
  readonly generationId: string;
  readonly providerSlug: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly providerCostPicoUsd: bigint | null;
  readonly estimatedCostPicoUsd: bigint;
  readonly currency: string;
  readonly billingMetadata: Record<string, unknown>;
}

export interface MeteringRepository {
  recordBillingUsageAndRollup(input: BillingUsageInsert): Promise<void>;
  getWorkspaceUsageSummary(workspaceId: string): Promise<{
    readonly totalRequests: number;
    readonly totalInputTokens: string;
    readonly totalOutputTokens: string;
    readonly totalCachedTokens: string;
    readonly totalEstimatedPicoUsd: string;
  }>;
}
