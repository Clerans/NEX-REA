export type PlanTier = "FREE" | "STARTER" | "PRO" | "TEAM" | "BUSINESS" | "ENTERPRISE";
export type PlanStatus = "ACTIVE" | "ARCHIVED" | "DRAFT";
export type BillingInterval = "MONTHLY" | "ANNUAL" | "CUSTOM";

export type SubscriptionStatus =
  | "INCOMPLETE"
  | "TRIALING"
  | "ACTIVE"
  | "PAST_DUE"
  | "PAUSED"
  | "CANCEL_AT_PERIOD_END"
  | "CANCELED"
  | "EXPIRED";

export type InvoiceStatus = "DRAFT" | "OPEN" | "PAID" | "PAST_DUE" | "VOID" | "UNCOLLECTIBLE";
export type PaymentStatus =
  | "PENDING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELED"
  | "REFUNDED"
  | "PARTIALLY_REFUNDED";
export type RefundStatus = "PENDING" | "SUCCEEDED" | "FAILED";
export type WebhookProcessingStatus =
  | "RECEIVED"
  | "PROCESSING"
  | "PROCESSED"
  | "FAILED"
  | "IGNORED";

export type EntitlementKey =
  | "ai.chat"
  | "ai.models"
  | "projects.create"
  | "projects.max"
  | "knowledge.search"
  | "documents.upload"
  | "storage.max_bytes"
  | "agents.execute"
  | "agents.max_concurrent"
  | "agents.advanced_profiles"
  | "tools.execute"
  | "mcp.connect"
  | "browser.research"
  | "coding.workspace"
  | "workflows.execute"
  | "workflows.max_active"
  | "team.members.max"
  | "api.access"
  | "priority.support";

export interface PlanFeatureSpec {
  readonly featureKey: EntitlementKey;
  readonly valueType: "BOOLEAN" | "LIMIT" | "TEXT";
  readonly boolValue?: boolean;
  readonly limitValue?: bigint;
  readonly textValue?: string;
}

export interface PlanPriceSpec {
  readonly interval: BillingInterval;
  readonly currency: string;
  readonly unitAmountMinor: bigint | null;
}

export interface PlanDefinition {
  readonly tier: PlanTier;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly trialDays: number;
  readonly isCustomEnterprise: boolean;
  readonly prices: readonly PlanPriceSpec[];
  readonly features: readonly PlanFeatureSpec[];
}

export interface NormalizedEntitlement {
  readonly featureKey: EntitlementKey;
  readonly allowed: boolean;
  readonly limit: bigint | null;
  readonly textValue: string | null;
  readonly source: "PLAN" | "OVERRIDE" | "FALLBACK_FREE";
}

export interface TaxConfig {
  /** Basis points (100 bps = 1.00%, 1000 bps = 10.00%). Never floating-point. */
  readonly rateBasisPoints: number;
  readonly taxLabel: string;
}

export interface PaymentProviderCapabilities {
  readonly supportsCheckoutSession: boolean;
  readonly supportsRefunds: boolean;
  readonly supportsPartialRefunds: boolean;
  readonly supportsWebhooks: boolean;
}

export type NormalizedWebhookEventType =
  | "payment.succeeded"
  | "payment.failed"
  | "refund.succeeded"
  | "subscription.canceled"
  | "subscription.past_due"
  | "unknown";

export interface NormalizedWebhookEvent {
  readonly externalEventId: string;
  readonly provider: string;
  readonly eventType: NormalizedWebhookEventType;
  readonly occurredAt: Date;
  readonly organizationId?: string;
  readonly subscriptionId?: string;
  readonly invoiceId?: string;
  readonly externalPaymentId?: string;
  readonly externalRefundId?: string;
  readonly amountMinor?: bigint;
  readonly currency?: string;
  readonly failureCode?: string;
  readonly failureMessage?: string;
  readonly rawPayload: Record<string, unknown>;
}
