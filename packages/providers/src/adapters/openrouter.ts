import OpenAI from "openai";
import type { ChatCompletionTool } from "openai/resources/chat/completions/completions.js";
import type {
  AIProviderAdapter,
  FinishReason,
  ProviderCapabilities,
  ProviderChatRequest,
  ProviderDispatchCredentials,
  ProviderHealthResult,
  ProviderModelDescriptor,
  ProviderStreamEvent,
} from "../contracts.js";
import { normalizeProviderError, safeJsonParseObject } from "../errors.js";
import {
  validateProviderDispatchCredentials,
  type EndpointGuardOptions,
} from "../security/endpointGuard.js";
import { createSsrfSafeFetch } from "../security/ssrfFetch.js";
import { toOpenAiMessages } from "./openai.js";

const mapFinishReason = (reason: string | null | undefined): FinishReason => {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "unknown";
  }
};

interface OpenRouterRawModel {
  readonly id: string;
  readonly name?: string;
  readonly context_length?: number;
  readonly pricing?: {
    readonly prompt?: string;
    readonly completion?: string;
  };
  readonly architecture?: {
    readonly modality?: string;
  };
  readonly supported_parameters?: readonly string[];
}

const perTokenUsdStrToPer1MMicros = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num * 1_000_000_000_000);
};

export class OpenRouterProviderAdapter implements AIProviderAdapter {
  public readonly slug = "openrouter" as const;

  constructor(private readonly guardOptions: EndpointGuardOptions = {}) {}

  private async buildSafeFetch(credentials: ProviderDispatchCredentials) {
    const { baseUrl } = await validateProviderDispatchCredentials(credentials, this.guardOptions);
    const isLocalTest =
      this.guardOptions.testAllowHttpLocalhost === true && baseUrl.startsWith("http://127.0.0.1");

    const safeFetch = createSsrfSafeFetch({
      allowHttp: isLocalTest,
      allowLocalhost: isLocalTest,
      ...(credentials.timeoutMs !== undefined ? { timeoutMs: credentials.timeoutMs } : {}),
      ...(credentials.maxResponseBytes !== undefined ? { maxResponseBytes: credentials.maxResponseBytes } : {}),
      ...(this.guardOptions.dnsResolver !== undefined ? { dnsResolver: this.guardOptions.dnsResolver } : {}),
    });

    return { baseUrl, safeFetch };
  }

  public detectCapabilities(modelId: string): ProviderCapabilities {
    const lower = modelId.toLowerCase();
    return {
      streaming: true,
      tools: true,
      vision: lower.includes("vision") || lower.includes("claude") || lower.includes("gpt-4") || lower.includes("gemini"),
      reasoning: lower.includes("r1") || lower.includes("o1") || lower.includes("o3") || lower.includes("thinking"),
      jsonMode: true,
      maxContextTokens: 128_000,
    };
  }

  public async listModels(
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): Promise<readonly ProviderModelDescriptor[]> {
    try {
      const { baseUrl, safeFetch } = await this.buildSafeFetch(credentials);
      const res = await safeFetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${credentials.apiKey ?? ""}`,
          "HTTP-Referer": "https://nexvision.ai",
          "X-Title": "NEXVISION AI",
        },
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) {
        const text = await res.text();
        throw { status: res.status, message: text || `HTTP ${res.status}` };
      }
      const json = (await res.json()) as { data?: OpenRouterRawModel[] };
      const items = Array.isArray(json.data) ? json.data : [];

      return items.map((m) => {
        const inputMicros = perTokenUsdStrToPer1MMicros(m.pricing?.prompt);
        const outputMicros = perTokenUsdStrToPer1MMicros(m.pricing?.completion);
        const baseCaps = this.detectCapabilities(m.id);
        const params = new Set(m.supported_parameters ?? []);

        return {
          provider: "openrouter" as const,
          id: m.id,
          displayName: m.name || m.id,
          capabilities: {
            ...baseCaps,
            tools: params.size > 0 ? params.has("tools") : baseCaps.tools,
            vision: m.architecture?.modality ? m.architecture.modality.includes("image") : baseCaps.vision,
            maxContextTokens: typeof m.context_length === "number" ? m.context_length : baseCaps.maxContextTokens,
          },
          ...(inputMicros !== undefined && outputMicros !== undefined
            ? {
                pricingMicros: {
                  inputPer1MTokensMicros: inputMicros,
                  outputPer1MTokensMicros: outputMicros,
                },
              }
            : {}),
          isDynamic: true,
        };
      });
    } catch (err) {
      throw normalizeProviderError("openrouter", err, credentials.apiKey);
    }
  }

  public async healthCheck(
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): Promise<ProviderHealthResult> {
    const start = performance.now();
    try {
      await this.listModels(credentials, signal);
      return { ok: true, latencyMs: Math.round((performance.now() - start) * 100) / 100 };
    } catch (err) {
      const normalized = normalizeProviderError("openrouter", err, credentials.apiKey);
      return {
        ok: false,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: normalized.message,
      };
    }
  }

  public async *streamChat(
    request: ProviderChatRequest,
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderStreamEvent> {
    let streamedAnyToken = false;
    let started = false;
    let finishReason: FinishReason = "unknown";
    const toolBuffers = new Map<number, { id: string; name: string; args: string }>();

    try {
      const { baseUrl, safeFetch } = await this.buildSafeFetch(credentials);
      const client = new OpenAI({
        apiKey: credentials.apiKey ?? "",
        baseURL: baseUrl,
        maxRetries: 0,
        timeout: credentials.timeoutMs ?? 60_000,
        fetch: safeFetch,
        defaultHeaders: {
          "HTTP-Referer": "https://nexvision.ai",
          "X-Title": "NEXVISION AI",
          ...credentials.extraHeaders,
        },
      });

      const tools: ChatCompletionTool[] | undefined = request.tools?.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));

      const stream = await client.chat.completions.create(
        {
          model: request.model,
          messages: toOpenAiMessages(request),
          stream: true,
          stream_options: { include_usage: true },
          ...(tools && tools.length > 0 ? { tools } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
        },
        signal ? { signal } : undefined,
      );

      for await (const chunk of stream) {
        if (!started) {
          started = true;
          yield {
            type: "response.start",
            provider: "openrouter",
            model: chunk.model || request.model,
            ...(chunk.id ? { responseId: chunk.id } : {}),
          };
        }

        const choice = chunk.choices[0];
        if (choice) {
          const delta = choice.delta as {
            content?: string | null;
            reasoning?: string | null;
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };

          if (delta.reasoning) {
            streamedAnyToken = true;
            yield { type: "thinking.delta", delta: delta.reasoning };
          }
          if (delta.content) {
            streamedAnyToken = true;
            yield { type: "text.delta", delta: delta.content };
          }
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              let buf = toolBuffers.get(tc.index);
              if (!buf) {
                buf = {
                  id: tc.id ?? `or_call_${tc.index}`,
                  name: tc.function?.name ?? "unknown",
                  args: "",
                };
                toolBuffers.set(tc.index, buf);
                streamedAnyToken = true;
                yield { type: "tool_call.start", index: tc.index, id: buf.id, name: buf.name };
              } else {
                if (tc.id) buf.id = tc.id;
                if (tc.function?.name) buf.name = tc.function.name;
              }
              if (tc.function?.arguments) {
                buf.args += tc.function.arguments;
                streamedAnyToken = true;
                yield { type: "tool_call.delta", index: tc.index, argumentsDelta: tc.function.arguments };
              }
            }
          }
          if (choice.finish_reason) {
            finishReason = mapFinishReason(choice.finish_reason);
          }
        }

        if (chunk.usage) {
          const anyUsage = chunk.usage as typeof chunk.usage & { cost?: number };
          const reportedCostMicros =
            typeof anyUsage.cost === "number" && Number.isFinite(anyUsage.cost)
              ? Math.round(anyUsage.cost * 1_000_000)
              : undefined;
          yield {
            type: "usage",
            usage: {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
              cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
              reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
              ...(reportedCostMicros !== undefined ? { providerReportedCostMicros: reportedCostMicros } : {}),
            },
          };
        }
      }

      for (const [index, buf] of toolBuffers.entries()) {
        yield {
          type: "tool_call.done",
          index,
          id: buf.id,
          name: buf.name,
          input: safeJsonParseObject(buf.args),
        };
      }

      yield { type: "response.done", finishReason };
    } catch (err) {
      if (signal?.aborted) {
        yield { type: "response.done", finishReason: "cancelled" };
        return;
      }
      yield {
        type: "error",
        error: normalizeProviderError("openrouter", err, credentials.apiKey),
        streamedAnyToken,
      };
    }
  }
}
