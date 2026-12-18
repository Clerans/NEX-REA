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

export interface McpServerItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly description: string | null;
  readonly transportType: "STREAMABLE_HTTP" | "STDIO";
  readonly endpointUrl: string | null;
  readonly command: string | null;
  readonly args: readonly string[];
  readonly allowLocalhost: boolean;
  readonly enabled: boolean;
  readonly status: "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "ERROR";
  readonly lastError: string | null;
  readonly lastConnectedAt: string | null;
  readonly toolCount: number;
  readonly credentials: ReadonlyArray<{
    readonly id: string;
    readonly authType: string;
    readonly keyMask: string;
  }>;
}

export interface McpDiscoveredToolItem {
  readonly id: string;
  readonly serverId: string;
  readonly externalName: string;
  readonly normalizedToolKey: string;
  readonly description: string;
  readonly assignedRiskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly inputSchemaJson: Record<string, unknown>;
}

export interface WorkspaceToolItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: "BUILTIN" | "MCP";
  readonly mcpServerId: string | null;
  readonly riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly effectiveRiskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly defaultPolicy: "AUTO" | "ASK" | "DENY";
  readonly effectiveDecision: "AUTO" | "ASK" | "DENY";
  readonly decisionReason: string;
  readonly policyVersion: number;
  readonly timeoutMs: number;
  readonly enabled: boolean;
}

export interface ToolApprovalItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly agentRunId: string | null;
  readonly toolExecutionId: string;
  readonly toolKey: string;
  readonly toolName: string;
  readonly mcpServerId: string | null;
  readonly riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly argumentsJson: Record<string, unknown>;
  readonly actionSummary: string;
  readonly expectedImpact: string;
  readonly requestHash: string;
  readonly policyVersion: number;
  readonly status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED";
  readonly expiresAt: string;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

export interface AgentRunItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly taskPrompt: string;
  readonly status: string;
  readonly providerSlug: string | null;
  readonly modelId: string | null;
  readonly currentStep: number;
  readonly finalResponse: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly budget?: {
    readonly maxSteps: number;
    readonly usedSteps: number;
    readonly maxToolCalls: number;
    readonly usedToolCalls: number;
    readonly maxModelCalls: number;
    readonly usedModelCalls: number;
    readonly maxInputTokens: number;
    readonly usedInputTokens: number;
    readonly maxOutputTokens: number;
    readonly usedOutputTokens: number;
    readonly maxCostPicoUsd: string;
    readonly usedCostPicoUsd: string;
    readonly maxRuntimeMs: number;
  };
}

export interface AgentMetricsSummary {
  readonly agents: {
    readonly totalRuns: number;
    readonly successfulRuns: number;
    readonly failedRuns: number;
    readonly cancelledRuns: number;
    readonly budgetExhaustionCount: number;
  };
  readonly tools: {
    readonly executionCount: number;
    readonly succeededCount: number;
    readonly failedCount: number;
    readonly timeoutCount: number;
    readonly averageLatencyMs: number;
    readonly approvalRejectionRate: number;
  };
  readonly mcp: {
    readonly totalServers: number;
    readonly connectedServers: number;
    readonly errorServers: number;
  };
  readonly security: {
    readonly integrityOrPolicyRejections: number;
    readonly expiredApprovals: number;
  };
}

export interface AgentProfileVersionItem {
  readonly id: string;
  readonly version: number;
  readonly systemInstruction: string;
  readonly defaultProvider: string | null;
  readonly defaultModel: string | null;
  readonly allowedProvidersJson: readonly string[];
  readonly allowedToolsJson: readonly string[];
  readonly allowedMcpServersJson: readonly string[];
  readonly riskCeiling: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxCostPicoUsd: string;
  readonly maxRuntimeMs: number;
  readonly createdAt: string;
}

export interface AgentProfileItem {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly organizationId: string | null;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly isBuiltin: boolean;
  readonly enabled: boolean;
  readonly currentVersion: number;
  readonly versions?: readonly AgentProfileVersionItem[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MultiAgentTaskItem {
  readonly id: string;
  readonly runId: string;
  readonly parentTaskId: string | null;
  readonly profileSlug: string | null;
  readonly title: string;
  readonly objective: string;
  readonly status: string;
  readonly depth: number;
  readonly resultSummary: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface BrowserSourceItem {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly excerpt: string;
  readonly status: string;
  readonly retrievedAt: string;
}

export interface BrowserSessionItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly query: string;
  readonly status: string;
  readonly maxPages: number;
  readonly pagesVisited: number;
  readonly reportSummary: string | null;
  readonly errorMessage: string | null;
  readonly sources?: readonly BrowserSourceItem[];
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface RepositoryConnectionItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly name: string;
  readonly provider: "LOCAL" | "GITHUB";
  readonly localPath: string;
  readonly remoteUrl: string | null;
  readonly defaultBranch: string;
  readonly enabled: boolean;
  readonly createdAt: string;
}

export interface CodeChangeSetItem {
  readonly id: string;
  readonly codingWorkspaceId: string;
  readonly changedFilesJson: readonly string[];
  readonly diffText: string;
  readonly approvalId: string | null;
  readonly status: "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "APPLIED";
  readonly createdAt: string;
}

export interface CodingTaskItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly objective: string;
  readonly branchName: string;
  readonly status: string;
  readonly summary: string | null;
  readonly repository?: {
    readonly id: string;
    readonly name: string;
    readonly defaultBranch: string;
  };
  readonly changeSets?: readonly CodeChangeSetItem[];
  readonly executionRecords?: ReadonlyArray<{
    readonly id: string;
    readonly command: string;
    readonly exitCode: number | null;
    readonly stdoutExcerpt: string | null;
    readonly stderrExcerpt: string | null;
    readonly durationMs: number | null;
  }>;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface WorkflowNodeItem {
  readonly key: string;
  readonly type: string;
  readonly label: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly config: Record<string, unknown>;
}

export interface WorkflowEdgeItem {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly condition?: string;
}

export interface WorkflowVersionItem {
  readonly id: string;
  readonly version: number;
  readonly nodesJson: readonly WorkflowNodeItem[];
  readonly edgesJson: readonly WorkflowEdgeItem[];
  readonly publishedAt: string | null;
  readonly createdAt: string;
}

export interface WorkflowDefinitionItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly currentVersion: number;
  readonly enabled: boolean;
  readonly versions?: readonly WorkflowVersionItem[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkflowExecutionItem {
  readonly id: string;
  readonly workflowId: string;
  readonly version: number;
  readonly status: string;
  readonly triggerType: string;
  readonly errorMessage: string | null;
  readonly nodeExecutions?: ReadonlyArray<{
    readonly id: string;
    readonly nodeId: string;
    readonly nodeType: string;
    readonly status: string;
    readonly outputJson: unknown;
    readonly errorMessage: string | null;
  }>;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface ScheduleItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly name: string;
  readonly triggerType: "CRON" | "DAILY" | "WEEKLY" | "MONTHLY" | "ONE_TIME";
  readonly cronExpression: string | null;
  readonly timezone: string;
  readonly status: "ACTIVE" | "PAUSED";
  readonly enabled?: boolean;
  readonly paused?: boolean;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly workflow?: {
    readonly id: string;
    readonly name: string;
  };
  readonly runs?: ReadonlyArray<{
    readonly id: string;
    readonly slotKey: string;
    readonly status: string;
    readonly workflowExecutionId: string | null;
    readonly errorMessage: string | null;
    readonly triggeredAt: string;
  }>;
}
