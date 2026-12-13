import type { ArtifactKind, SandboxBuildResult } from "@nexvision/artifacts";

export type ProviderSlug = "openai" | "anthropic" | "gemini" | "openrouter" | "ollama";

export interface AuthUser {
  readonly userId: string;
  readonly sessionId: string;
  readonly email: string;
  readonly displayName: string;
}

export interface WorkspaceSummary {
  readonly id: string;
  readonly type: "PERSONAL" | "ORGANIZATION";
  readonly name: string;
  readonly slug: string;
  readonly ownerUserId: string | null;
  readonly organizationId: string | null;
  readonly organization?: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
  } | null;
}

export interface ProviderRegistryItem {
  readonly id: string;
  readonly slug: ProviderSlug;
  readonly displayName: string;
  readonly defaultBaseUrl: string | null;
  readonly requiresApiKey: boolean;
  readonly supportsCustomBaseUrl: boolean;
}

export interface ProviderCredentialItem {
  readonly id: string;
  readonly providerSlug: ProviderSlug;
  readonly label: string;
  readonly baseUrl: string | null;
  readonly keyMask: string;
  readonly isEnabled: boolean;
  readonly keyVersion: number;
  readonly createdAt: string;
}

export interface ModelCatalogItem {
  readonly provider: ProviderSlug;
  readonly modelId: string;
  readonly displayName: string;
  readonly capabilities: {
    readonly streaming: boolean;
    readonly tools: boolean;
    readonly vision: boolean;
    readonly reasoning: boolean;
    readonly jsonMode: boolean;
    readonly maxContextTokens?: number;
  };
  readonly privacyClass: string;
  readonly pricingMicros: {
    readonly inputPer1MTokensMicros: number;
    readonly outputPer1MTokensMicros: number;
    readonly cachedInputPer1MTokensMicros?: number;
  } | null;
  readonly configuredInWorkspace: boolean;
  readonly providerHealthy: boolean;
  readonly modelHealthy: boolean;
  readonly blockedByOrg: boolean;
}

export interface ModelPreferenceItem {
  readonly mode: "MANUAL" | "AUTO";
  readonly preferredProvider: ProviderSlug | null;
  readonly preferredModel: string | null;
  readonly strategy: "balanced" | "cost" | "latency";
  readonly orgPolicyJson?: {
    readonly allowedProviders?: ProviderSlug[];
    readonly blockedModels?: string[];
    readonly requireSamePrivacyClass?: boolean;
  } | null;
}

export type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking?: string; readonly text?: string }
  | {
      readonly type: "image";
      readonly source:
        | { readonly kind: "base64"; readonly mediaType: string; readonly data: string }
        | { readonly kind: "url"; readonly url: string };
    }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly input: Record<string, unknown>;
    }
  | {
      readonly type: "tool_result";
      readonly toolUseId: string;
      readonly content: string;
      readonly isError?: boolean;
    };

export interface ConversationItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly title: string;
  readonly systemPrompt: string | null;
  readonly activeBranchId: string | null;
  readonly isArchived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BranchItem {
  readonly id: string;
  readonly conversationId: string;
  readonly name: string;
  readonly headMessageId: string | null;
  readonly parentBranchId: string | null;
  readonly forkFromMessageId: string | null;
  readonly createdAt: string;
}

export interface MessageItem {
  readonly id: string;
  readonly conversationId: string;
  readonly branchId: string | null;
  readonly parentId: string | null;
  readonly sequenceNumber: number;
  readonly role: "SYSTEM" | "USER" | "ASSISTANT" | "TOOL";
  readonly status: "PENDING" | "STREAMING" | "COMPLETED" | "STOPPED" | "FAILED";
  readonly contentBlocks: readonly ContentBlock[];
  readonly textContent: string;
  readonly providerSlug: string | null;
  readonly modelId: string | null;
  readonly finishReason: string | null;
  readonly isEdited: boolean;
  readonly createdAt: string;
}

export interface ProjectItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdById: string;
  readonly name: string;
  readonly description: string | null;
  readonly instructions: string | null;
  readonly preferredProvider: ProviderSlug | null;
  readonly preferredModel: string | null;
  readonly isArchived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly _count?: {
    readonly documents: number;
    readonly conversations: number;
    readonly artifacts: number;
  };
}

export interface ProjectDocumentItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly filename: string;
  readonly mimeType: string;
  readonly format?: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly status:
    | "PENDING"
    | "UPLOADED"
    | "QUEUED"
    | "PROCESSING"
    | "INDEXING"
    | "READY"
    | "COMPLETED"
    | "FAILED";
  readonly errorMessage: string | null;
  readonly chunkCount: number;
  readonly pageCount?: number | null;
  readonly isScanned?: boolean;
  readonly metadataJson?: Record<string, unknown> | null;
  readonly processingAttempt?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ArtifactVersionItem {
  readonly id: string;
  readonly artifactId: string;
  readonly versionNumber: number;
  readonly content: string;
  readonly language: string | null;
  readonly changeSummary: string | null;
  readonly createdAt: string;
}

export interface ArtifactItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly conversationId: string | null;
  readonly messageId: string | null;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string | null;
  readonly latestVersionNumber: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly versions?: readonly ArtifactVersionItem[];
}

export interface ArtifactDetailResponse {
  readonly artifact: ArtifactItem;
  readonly versions: readonly ArtifactVersionItem[];
  readonly sandbox: SandboxBuildResult | null;
}

export interface UsageResponse {
  readonly summary: {
    readonly totalRequests: number;
    readonly totalInputTokens: number;
    readonly totalOutputTokens: number;
    readonly totalCachedTokens: number;
    readonly totalEstimatedPicoUsd: string;
    readonly totalEstimatedUsd: string;
  };
  readonly recentBillingRecords: ReadonlyArray<{
    readonly id: string;
    readonly conversationId: string;
    readonly generationId: string;
    readonly providerSlug: string;
    readonly modelId: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedTokens: number;
    readonly estimatedCostUsd: string;
    readonly recordedAt: string;
  }>;
  readonly dailyAnalytics: ReadonlyArray<{
    readonly id: string;
    readonly day: string;
    readonly providerSlug: string;
    readonly modelId: string;
    readonly requestCount: number;
    readonly totalInputTokens: string;
    readonly totalOutputTokens: string;
    readonly totalEstimatedUsd: string;
  }>;
}
