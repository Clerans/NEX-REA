import type { z } from "zod";

export type ToolCategory =
  | "information_retrieval"
  | "knowledge_management"
  | "productivity"
  | "development"
  | "business_operations"
  | "data_analysis"
  | "external_integrations";

export type ToolRiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type ToolExecutionMode = "SYNC" | "WORKER" | "MCP";

export type ToolPermissionPolicy = "AUTO" | "ASK" | "DENY";

export type ToolSource = "BUILTIN" | "MCP";

export type ToolExecutionStatus =
  | "REQUESTED"
  | "VALIDATING"
  | "AWAITING_APPROVAL"
  | "AUTHORIZED"
  | "QUEUED"
  | "RUNNING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED"
  | "TIMED_OUT"
  | "DENIED"
  | "EXPIRED";

export type ToolApprovalStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "EXPIRED"
  | "CANCELLED";

export interface JsonSchemaObject {
  readonly type?: string;
  readonly properties?: Record<string, unknown>;
  readonly required?: readonly string[];
  readonly [key: string]: unknown;
}

export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly category: ToolCategory;
  readonly source: ToolSource;
  readonly mcpServerId?: string;
  readonly workspaceId?: string;
  readonly riskLevel: ToolRiskLevel;
  readonly executionMode: ToolExecutionMode;
  readonly permissionPolicy: ToolPermissionPolicy;
  readonly timeoutMs: number;
  readonly enabled: boolean;
  readonly sideEffecting?: boolean;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly inputJsonSchema: JsonSchemaObject;
  readonly expectedImpact?: string;
}

export interface ToolExecutionContext {
  readonly userId: string;
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly projectId: string | null;
  readonly agentRunId?: string;
  readonly conversationId?: string;
  readonly permissions: ReadonlySet<string>;
  readonly correlationId: string;
  readonly signal?: AbortSignal;
}

export interface OrganizationToolRule {
  readonly toolId?: string;
  readonly toolKeyPattern?: string;
  readonly enabled: boolean;
  readonly effect: "ALLOW" | "REQUIRE_APPROVAL" | "DENY";
  readonly minRiskLevel?: ToolRiskLevel;
  readonly policyVersion: number;
}

export interface WorkspaceToolRule {
  readonly toolId: string;
  readonly enabled: boolean;
  readonly policyOverride?: ToolPermissionPolicy;
  readonly riskOverride?: ToolRiskLevel;
  readonly maxTimeoutMs?: number;
  readonly allowlistEnabled?: boolean;
  readonly policyVersion: number;
}

export interface UserToolRule {
  readonly toolId: string;
  readonly projectId: string | null;
  readonly effect: "ALLOW" | "ASK" | "DENY";
}

export interface ToolPolicyEvaluationInput {
  readonly tool: ToolDefinition;
  readonly userId: string;
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly projectId: string | null;
  readonly rbacPermissions: ReadonlySet<string>;
  readonly orgRules?: readonly OrganizationToolRule[];
  readonly workspaceRule?: WorkspaceToolRule;
  readonly workspaceHasAllowlist?: boolean;
  readonly userRules?: readonly UserToolRule[];
  readonly policyVersion?: number;
}

export interface ToolPolicyDecision {
  readonly decision: "AUTO" | "ASK" | "DENY";
  readonly effectiveRiskLevel: ToolRiskLevel;
  readonly policyVersion: number;
  readonly reason: string;
}

export interface BuiltinToolPorts {
  readonly searchProjectDocuments: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly projectId: string;
    readonly query: string;
    readonly limit: number;
  }) => Promise<{
    readonly citations: ReadonlyArray<{
      readonly documentId: string;
      readonly filename: string;
      readonly chunkIndex: number;
      readonly pageNumber: number | null;
      readonly sectionTitle: string | null;
      readonly content: string;
      readonly score: number;
    }>;
  }>;

  readonly getDocumentSections: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly documentId: string;
    readonly startChunk: number;
    readonly limit: number;
  }) => Promise<{
    readonly documentId: string;
    readonly filename: string;
    readonly sections: ReadonlyArray<{
      readonly chunkIndex: number;
      readonly pageNumber: number | null;
      readonly sectionTitle: string | null;
      readonly content: string;
    }>;
  }>;

  readonly searchProjectMemory: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly projectId: string;
    readonly query: string;
    readonly limit: number;
  }) => Promise<{
    readonly memories: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly memoryType: string;
      readonly content: string;
      readonly sourceRef: string | null;
    }>;
  }>;

  readonly getProjectInstructions: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly projectId: string;
  }) => Promise<{
    readonly projectId: string;
    readonly name: string;
    readonly instructions: string | null;
  }>;

  readonly getConversationContext: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly conversationId: string;
    readonly limit: number;
  }) => Promise<{
    readonly conversationId: string;
    readonly title: string;
    readonly messages: ReadonlyArray<{
      readonly role: string;
      readonly content: string;
      readonly createdAt: string;
    }>;
  }>;

  readonly summarizeConversation: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly conversationId: string;
    readonly maxMessages: number;
  }) => Promise<{
    readonly conversationId: string;
    readonly title: string;
    readonly messageCount: number;
    readonly digest: string;
  }>;

  readonly readWorkspaceInfo: (params: {
    readonly workspaceId: string;
    readonly userId: string;
  }) => Promise<{
    readonly id: string;
    readonly name: string;
    readonly type: string;
    readonly organizationId: string | null;
  }>;

  readonly getProjectMetadata: (params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly projectId: string;
  }) => Promise<{
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly documentCount: number;
    readonly memoryCount: number;
  }>;
}
