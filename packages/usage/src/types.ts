export type UsageResourceType =
  | "AI_TOKENS"
  | "AI_REQUEST"
  | "TOOL_EXECUTION"
  | "AGENT_EXECUTION"
  | "BROWSER_RESEARCH"
  | "WORKFLOW_EXECUTION"
  | "DOCUMENT_STORAGE"
  | "FILE_UPLOAD"
  | "DOCUMENT_PROCESSING"
  | "OTHER";

export type UsageUnit = "TOKEN" | "REQUEST" | "EXECUTION" | "BYTE" | "SECOND" | "JOB" | "UNIT";
export type UsageActorType = "USER" | "AGENT" | "WORKFLOW" | "SCHEDULE" | "SYSTEM";
export type UsageReservationStatus = "RESERVED" | "COMMITTED" | "RELEASED" | "EXPIRED";

export interface UsagePricingRecord {
  readonly provider: string;
  readonly model: string;
  readonly pricingVersion: string;
  readonly inputPer1MTokensMicros: bigint;
  readonly outputPer1MTokensMicros: bigint;
  readonly cachedPer1MTokensMicros: bigint;
  readonly currency: string;
  readonly effectiveFrom: Date;
  readonly sourceRef: string;
}

export interface CanonicalUsageEventInput {
  readonly organizationId: string;
  readonly workspaceId?: string | null;
  readonly userId?: string | null;
  readonly actorType: UsageActorType;
  readonly actorId?: string | null;
  readonly rootExecutionId?: string | null;
  readonly parentExecutionId?: string | null;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly resourceType: UsageResourceType;
  readonly operation: string;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly pricingVersion?: string | null;
  readonly quantity: bigint;
  readonly unit: UsageUnit;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedTokens?: number;
  readonly estimatedCostPicoUsd: bigint;
  readonly actualCostPicoUsd?: bigint | null;
  readonly estimatedCostMinor: bigint;
  readonly actualCostMinor?: bigint | null;
  readonly currency: string;
  readonly isBillable?: boolean;
  readonly billingPeriodStart: Date;
  readonly billingPeriodEnd: Date;
  readonly metadata?: Record<string, unknown>;
  readonly occurredAt?: Date;
}

export interface QuotaEvaluationResult {
  readonly allowed: boolean;
  readonly hardLimit: bigint | null;
  readonly used: bigint;
  readonly reserved: bigint;
  readonly requested: bigint;
  readonly remaining: bigint | null;
  readonly utilizationPercent: number;
  readonly softWarningTriggered: boolean;
  readonly reason?: string;
}
