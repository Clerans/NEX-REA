export type ProjectMemoryType =
  | "PROJECT_INSTRUCTION"
  | "USER_FACT"
  | "DOCUMENT_KNOWLEDGE"
  | "CONVERSATION_SUMMARY"
  | "PROJECT_PREFERENCE"
  | "AGENT_PROFILE_MEMORY"
  | "TASK_SUMMARY"
  | "WORKFLOW_SUMMARY"
  | "RESEARCH_EVIDENCE";

export type ProjectMemoryStatus = "PENDING_APPROVAL" | "APPROVED" | "ARCHIVED";

export interface ProjectMemoryEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly memoryType: ProjectMemoryType;
  readonly status: ProjectMemoryStatus;
  readonly title: string;
  readonly content: string;
  readonly sourceRef: string | null;
  readonly sourceDocumentId: string | null;
  readonly version: number;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RetrievedCitationInput {
  readonly documentId: string;
  readonly filename: string;
  readonly chunkId: string;
  readonly chunkIndex: number;
  readonly pageNumber: number | null;
  readonly sectionTitle: string | null;
  readonly content: string;
  readonly score: number;
}
