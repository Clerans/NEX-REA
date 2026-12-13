import type { AppError } from "@nexvision/shared";

export type ProviderSlug = "openai" | "anthropic" | "gemini" | "openrouter" | "ollama";

export type ImageSource =
  | { readonly kind: "base64"; readonly mediaType: string; readonly data: string }
  | { readonly kind: "url"; readonly url: string };

export type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking: string; readonly signature?: string }
  | { readonly type: "image"; readonly source: ImageSource }
  | { readonly type: "tool_use"; readonly id: string; readonly name: string; readonly input: Record<string, unknown> }
  | { readonly type: "tool_result"; readonly toolUseId: string; readonly content: string; readonly isError?: boolean };

export interface CanonicalMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: readonly ContentBlock[];
  readonly toolCallId?: string;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface ProviderChatRequest {
  readonly model: string;
  readonly systemPrompt?: string;
  readonly messages: readonly CanonicalMessage[];
  readonly tools?: readonly ToolDefinition[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly thinkingBudgetTokens?: number;
  readonly responseFormat?: "text" | "json";
  readonly metadata?: Record<string, string>;
}

export interface ProviderCapabilities {
  readonly streaming: boolean;
  readonly tools: boolean;
  readonly vision: boolean;
  readonly reasoning: boolean;
  readonly jsonMode: boolean;
  readonly maxContextTokens: number | null;
}

export interface ModelPricingMicros {
  /** Micro-dollars ($1 = 1_000_000) per 1M input tokens */
  readonly inputPer1MTokensMicros: number;
  /** Micro-dollars ($1 = 1_000_000) per 1M output tokens */
  readonly outputPer1MTokensMicros: number;
  /** Micro-dollars ($1 = 1_000_000) per 1M cached input tokens */
  readonly cachedInputPer1MTokensMicros?: number;
}

export interface ProviderModelDescriptor {
  readonly provider: ProviderSlug;
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
  readonly pricingMicros?: ModelPricingMicros;
  readonly isDynamic?: boolean;
}

export interface NormalizedUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
  readonly providerReportedCostMicros?: number;
}

export type FinishReason =
  | "stop"
  | "length"
  | "tool_calls"
  | "content_filter"
  | "cancelled"
  | "error"
  | "unknown";

export type ProviderStreamEvent =
  | {
      readonly type: "response.start";
      readonly provider: ProviderSlug;
      readonly model: string;
      readonly responseId?: string;
    }
  | { readonly type: "thinking.delta"; readonly delta: string }
  | { readonly type: "text.delta"; readonly delta: string }
  | { readonly type: "tool_call.start"; readonly index: number; readonly id: string; readonly name: string }
  | { readonly type: "tool_call.delta"; readonly index: number; readonly argumentsDelta: string }
  | {
      readonly type: "tool_call.done";
      readonly index: number;
      readonly id: string;
      readonly name: string;
      readonly input: Record<string, unknown>;
    }
  | { readonly type: "usage"; readonly usage: NormalizedUsage }
  | { readonly type: "response.done"; readonly finishReason: FinishReason }
  | { readonly type: "error"; readonly error: AppError; readonly streamedAnyToken: boolean };

export interface ProviderDispatchCredentials {
  readonly provider: ProviderSlug;
  readonly apiKey: string | null;
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly extraHeaders?: Record<string, string>;
}

export interface ProviderHealthResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface AIProviderAdapter {
  readonly slug: ProviderSlug;
  listModels(credentials: ProviderDispatchCredentials, signal?: AbortSignal): Promise<readonly ProviderModelDescriptor[]>;
  detectCapabilities(modelId: string): ProviderCapabilities;
  streamChat(
    request: ProviderChatRequest,
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderStreamEvent>;
  healthCheck(credentials: ProviderDispatchCredentials, signal?: AbortSignal): Promise<ProviderHealthResult>;
}
