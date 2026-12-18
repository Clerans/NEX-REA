export type WorkflowNodeType =
  | "TRIGGER_MANUAL"
  | "TRIGGER_SCHEDULE"
  | "TRIGGER_EVENT"
  | "AI_GENERATE"
  | "AGENT_SPECIALIST"
  | "TOOL_CALL"
  | "MCP_TOOL"
  | "KNOWLEDGE_SEARCH"
  | "LOGIC_CONDITION"
  | "LOGIC_BRANCH"
  | "LOGIC_LOOP"
  | "LOGIC_DELAY"
  | "LOGIC_MERGE"
  | "OUTPUT_TEXT"
  | "OUTPUT_REPORT"
  | "OUTPUT_NOTIFICATION"
  | "OUTPUT_SAVE_PROJECT";

export type WorkflowNodeStatus =
  | "PENDING"
  | "RUNNING"
  | "WAITING_FOR_APPROVAL"
  | "SUCCEEDED"
  | "FAILED"
  | "SKIPPED"
  | "CANCELLED";

export type WorkflowExecutionStatus =
  | "QUEUED"
  | "RUNNING"
  | "WAITING_FOR_APPROVAL"
  | "PAUSED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "TIMED_OUT";

export interface WorkflowNodeDefinition {
  readonly key: string;
  readonly type: WorkflowNodeType;
  readonly label: string;
  readonly config: Record<string, unknown>;
  readonly position?: { readonly x: number; readonly y: number };
}

export interface WorkflowEdgeDefinition {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly conditionLabel?: string;
}

export interface WorkflowNodeExecutionRecord {
  readonly nodeKey: string;
  readonly nodeType: WorkflowNodeType;
  readonly status: WorkflowNodeStatus;
  readonly output?: unknown;
  readonly approvalId?: string;
  readonly errorMessage?: string;
}

export interface WorkflowExecutionResult {
  readonly status: WorkflowExecutionStatus;
  readonly nodeRecords: readonly WorkflowNodeExecutionRecord[];
  readonly finalOutput: unknown;
  readonly pendingApprovalId?: string;
  readonly errorMessage?: string;
}

export interface WorkflowExecutionPorts {
  readonly runAiNode: (params: {
    readonly node: WorkflowNodeDefinition;
    readonly inputs: Record<string, unknown>;
  }) => Promise<unknown>;
  readonly runSpecialistNode: (params: {
    readonly node: WorkflowNodeDefinition;
    readonly inputs: Record<string, unknown>;
  }) => Promise<unknown>;
  readonly runToolNode: (params: {
    readonly node: WorkflowNodeDefinition;
    readonly inputs: Record<string, unknown>;
  }) => Promise<{ status: "SUCCEEDED" | "WAITING_FOR_APPROVAL" | "DENIED"; output?: unknown; approvalId?: string; reason?: string }>;
  readonly runKnowledgeSearch: (params: {
    readonly node: WorkflowNodeDefinition;
    readonly inputs: Record<string, unknown>;
  }) => Promise<unknown>;
  readonly saveProjectResult?: (params: {
    readonly node: WorkflowNodeDefinition;
    readonly inputs: Record<string, unknown>;
  }) => Promise<unknown>;
}
