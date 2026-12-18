import type { CanonicalMessage, ProviderDispatchCredentials, ProviderSlug } from "@nexvision/providers";
import type { RoutingCandidate, RoutingRequest } from "@nexvision/routing";
import type {
  OrganizationToolRule,
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionStatus,
  ToolPolicyDecision,
  UserToolRule,
  WorkspaceToolRule,
} from "@nexvision/tools";

export type AgentRunStatus =
  | "CREATED"
  | "PLANNING"
  | "DELEGATING"
  | "WAITING_FOR_AGENT"
  | "RUNNING"
  | "WAITING_FOR_APPROVAL"
  | "WAITING_FOR_TOOL"
  | "REVIEWING"
  | "REPLANNING"
  | "PAUSED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "TIMED_OUT"
  | "BUDGET_EXCEEDED";

export interface MultiAgentDelegationLimits {
  readonly maxDepth: number;
  readonly maxAgentsPerRun: number;
  readonly maxConcurrentSubtasks: number;
  readonly maxDelegations: number;
}

export const DEFAULT_DELEGATION_LIMITS: MultiAgentDelegationLimits = {
  maxDepth: 2,
  maxAgentsPerRun: 5,
  maxConcurrentSubtasks: 3,
  maxDelegations: 8,
};

export interface DelegatedSubtaskSpec {
  readonly taskId: string;
  readonly title: string;
  readonly objective: string;
  readonly profileSlug: string;
  readonly depth: number;
  readonly dependsOnTaskIds: readonly string[];
}

export interface DelegatedSubtaskResult {
  readonly taskId: string;
  readonly profileSlug: string;
  readonly status: "COMPLETED" | "FAILED" | "CANCELLED";
  readonly summary: string;
  readonly citations: readonly string[];
  readonly evidenceVerified: boolean;
  readonly usedInputTokens: number;
  readonly usedOutputTokens: number;
  readonly usedToolCalls: number;
  readonly usedModelCalls: number;
  readonly usedCostPicoUsd: bigint;
}

export interface SupervisorValidationResult {
  readonly valid: boolean;
  readonly reasons: readonly string[];
}

export interface AgentBudgetConfig {
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly maxModelCalls: number;
  readonly maxRuntimeMs: number;
  readonly maxToolRuntimeMs: number;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxCostPicoUsd: bigint;
  readonly maxToolOutputBytes: number;
  readonly maxContextTokens: number;
  readonly maxConcurrentRuns: number;
}

export const DEFAULT_AGENT_BUDGET_CONFIG: AgentBudgetConfig = {
  maxSteps: 8,
  maxToolCalls: 12,
  maxModelCalls: 10,
  maxRuntimeMs: 120_000,
  maxToolRuntimeMs: 20_000,
  maxInputTokens: 120_000,
  maxOutputTokens: 32_000,
  maxCostPicoUsd: 500_000_000_000n, // $0.50
  maxToolOutputBytes: 128 * 1024,
  maxContextTokens: 64_000,
  maxConcurrentRuns: 5,
};

export interface AgentBudgetUsageState {
  readonly usedSteps: number;
  readonly usedToolCalls: number;
  readonly usedModelCalls: number;
  readonly usedInputTokens: number;
  readonly usedOutputTokens: number;
  readonly usedCostPicoUsd: bigint;
  readonly startedAtMs: number;
}

export interface AgentPendingToolCall {
  readonly callId: string;
  readonly toolId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly executionId: string;
  readonly approvalId: string;
  readonly stepIndex: number;
}

export interface AgentRunStateSnapshot {
  readonly messages: readonly CanonicalMessage[];
  readonly pendingCalls: readonly AgentPendingToolCall[];
  readonly recentCallFingerprints: readonly string[];
  readonly systemContext?: string;
}

export interface PersistedAgentRun {
  readonly id: string;
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly projectId: string | null;
  readonly conversationId: string | null;
  readonly createdById: string;
  readonly idempotencyKey: string;
  readonly taskPrompt: string;
  readonly status: AgentRunStatus;
  readonly providerSlug: string | null;
  readonly modelId: string | null;
  readonly currentStep: number;
  readonly finalResponse: string | null;
  readonly stateSnapshotJson: AgentRunStateSnapshot | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
}

export interface PersistedToolExecutionRecord {
  readonly id: string;
  readonly status: ToolExecutionStatus;
  readonly approvalId: string | null;
  readonly outputJson: unknown;
  readonly errorMessage: string | null;
}

export interface PersistedApprovalRecord {
  readonly id: string;
  readonly status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED";
  readonly requestHash: string;
  readonly policyVersion: number;
  readonly expiresAt: Date;
}

export interface AgentPolicyResolverResult {
  readonly authorizedTools: ReadonlyArray<{ readonly tool: ToolDefinition; readonly decision: ToolPolicyDecision }>;
  readonly orgRules: readonly OrganizationToolRule[];
  readonly workspaceRulesByToolId: ReadonlyMap<string, WorkspaceToolRule>;
  readonly workspaceHasAllowlist: boolean;
  readonly userRules: readonly UserToolRule[];
  readonly executeToolFn: (
    tool: ToolDefinition,
    validatedArgs: unknown,
    ctx: ToolExecutionContext,
  ) => Promise<unknown>;
}

export interface AgentPersistencePort {
  getRun(runId: string): Promise<PersistedAgentRun | null>;
  getBudget(runId: string): Promise<{
    readonly config: AgentBudgetConfig;
    readonly usage: AgentBudgetUsageState;
  } | null>;
  updateRun(
    runId: string,
    patch: {
      readonly status?: AgentRunStatus;
      readonly providerSlug?: string | null;
      readonly modelId?: string | null;
      readonly currentStep?: number;
      readonly finalResponse?: string | null;
      readonly stateSnapshotJson?: AgentRunStateSnapshot | null;
      readonly errorCode?: string | null;
      readonly errorMessage?: string | null;
      readonly startedAt?: Date;
      readonly completedAt?: Date;
    },
  ): Promise<void>;
  updateBudgetUsage(runId: string, usage: AgentBudgetUsageState): Promise<void>;
  appendStep(step: {
    readonly runId: string;
    readonly stepIndex: number;
    readonly stepType: string;
    readonly status: string;
    readonly modelCallsUsed: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly toolExecutionId?: string;
    readonly approvalId?: string;
    readonly payloadJson: unknown;
    readonly durationMs: number;
  }): Promise<void>;
  appendEvent(runId: string, eventType: string, payload: Record<string, unknown>): Promise<{
    readonly id: string;
    readonly sequence: number;
    readonly eventType: string;
    readonly payloadJson: unknown;
  }>;
  findOrCreateToolExecution(params: {
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly projectId: string | null;
    readonly agentRunId: string;
    readonly conversationId: string | null;
    readonly requestedById: string;
    readonly toolId: string;
    readonly mcpServerId: string | null;
    readonly idempotencyKey: string;
    readonly inputJson: unknown;
  }): Promise<{ readonly record: PersistedToolExecutionRecord; readonly existed: boolean }>;
  updateToolExecution(
    executionId: string,
    patch: {
      readonly status: ToolExecutionStatus;
      readonly approvalId?: string | null;
      readonly outputJson?: unknown;
      readonly errorCode?: string | null;
      readonly errorMessage?: string | null;
      readonly durationMs?: number;
      readonly startedAt?: Date;
      readonly completedAt?: Date;
    },
  ): Promise<void>;
  createApprovalRequest(params: {
    readonly workspaceId: string;
    readonly agentRunId: string;
    readonly toolExecutionId: string;
    readonly requestedById: string;
    readonly toolId: string;
    readonly toolName: string;
    readonly mcpServerId: string | null;
    readonly riskLevel: string;
    readonly argumentsJson: unknown;
    readonly actionSummary: string;
    readonly expectedImpact: string;
    readonly requestHash: string;
    readonly policyVersion: number;
    readonly expiresAt: Date;
  }): Promise<PersistedApprovalRecord>;
  getApproval(approvalId: string): Promise<PersistedApprovalRecord | null>;
}

export interface AgentEventPublisher {
  publish(runId: string, event: { readonly sequence: number; readonly eventType: string; readonly payloadJson: unknown }): Promise<void>;
}

export interface RunExecutionParams {
  readonly runId: string;
  readonly rbacPermissions: ReadonlySet<string>;
  readonly routing: RoutingRequest;
  readonly resolveCredentials: (candidate: RoutingCandidate) => Promise<ProviderDispatchCredentials>;
  readonly resolveToolContext: () => Promise<AgentPolicyResolverResult>;
  readonly correlationId: string;
  readonly signal?: AbortSignal;
}

export type AgentExecutionStatusResult = {
  readonly runId: string;
  readonly status: AgentRunStatus;
  readonly finalResponse: string | null;
  readonly pendingApprovalIds: readonly string[];
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
};

export type SupportedAgentProvider = ProviderSlug;
