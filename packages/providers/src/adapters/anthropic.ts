import Anthropic from "@anthropic-ai/sdk";
import type {
  ContentBlockParam,
  MessageParam,
  Tool,
} from "@anthropic-ai/sdk/resources/messages/messages.js";
import type {
  AIProviderAdapter,
  CanonicalMessage,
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

const mapStopReason = (reason: string | null | undefined): FinishReason => {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return "unknown";
  }
};

export const detectAnthropicCapabilities = (modelId: string): ProviderCapabilities => {
  const lower = modelId.toLowerCase();
  const supportsReasoning =
    lower.includes("claude-3-7") ||
    lower.includes("claude-sonnet-4") ||
    lower.includes("claude-opus-4") ||
    lower.includes("claude-haiku-4") ||
    lower.includes("claude-4") ||
    lower.includes("claude-5");

  return {
    streaming: true,
    tools: true,
    vision: true,
    reasoning: supportsReasoning,
    jsonMode: true,
    maxContextTokens: 200_000,
  };
};

export const toAnthropicMessages = (
  messages: readonly CanonicalMessage[],
): { systemParts: string[]; messages: MessageParam[] } => {
  const systemParts: string[] = [];
  const out: MessageParam[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      const txt = msg.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (txt) systemParts.push(txt);
      continue;
    }

    if (msg.role === "tool") {
      const blocks: ContentBlockParam[] = msg.content.map((b) =>
        b.type === "tool_result"
          ? {
              type: "tool_result" as const,
              tool_use_id: b.toolUseId,
              content: b.content,
              ...(b.isError !== undefined ? { is_error: b.isError } : {}),
            }
          : {
              type: "tool_result" as const,
              tool_use_id: msg.toolCallId ?? "unknown",
              content: b.type === "text" ? b.text : JSON.stringify(b),
            },
      );
      out.push({ role: "user", content: blocks });
      continue;
    }

    const blocks: ContentBlockParam[] = [];
    for (const block of msg.content) {
      if (block.type === "text") {
        blocks.push({ type: "text", text: block.text });
      } else if (block.type === "image") {
        if (block.source.kind === "base64") {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: block.source.mediaType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
              data: block.source.data,
            },
          });
        } else {
          blocks.push({
            type: "image",
            source: {
              type: "url",
              url: block.source.url,
            },
          });
        }
      } else if (block.type === "tool_use") {
        blocks.push({
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: block.input,
        });
      } else if (block.type === "tool_result") {
        blocks.push({
          type: "tool_result",
          tool_use_id: block.toolUseId,
          content: block.content,
          ...(block.isError !== undefined ? { is_error: block.isError } : {}),
        });
      } else if (block.type === "thinking" && block.signature) {
        blocks.push({
          type: "thinking",
          thinking: block.thinking,
          signature: block.signature,
        });
      }
    }

    out.push({
      role: msg.role === "assistant" ? "assistant" : "user",
      content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
    });
  }

  return { systemParts, messages: out };
};

export class AnthropicProviderAdapter implements AIProviderAdapter {
  public readonly slug = "anthropic" as const;

  constructor(private readonly guardOptions: EndpointGuardOptions = {}) {}

  private async createClient(credentials: ProviderDispatchCredentials): Promise<Anthropic> {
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

    return new Anthropic({
      apiKey: credentials.apiKey ?? "",
      baseURL: baseUrl,
      maxRetries: 0,
      timeout: credentials.timeoutMs ?? 60_000,
      fetch: safeFetch,
      ...(credentials.extraHeaders ? { defaultHeaders: credentials.extraHeaders } : {}),
    });
  }

  public detectCapabilities(modelId: string): ProviderCapabilities {
    return detectAnthropicCapabilities(modelId);
  }

  public async listModels(
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): Promise<readonly ProviderModelDescriptor[]> {
    try {
      const client = await this.createClient(credentials);
      const page = await client.models.list(undefined, signal ? { signal } : undefined);
      return page.data.map((m) => ({
        provider: "anthropic" as const,
        id: m.id,
        displayName: m.display_name || m.id,
        capabilities: this.detectCapabilities(m.id),
        isDynamic: true,
      }));
    } catch (err) {
      throw normalizeProviderError("anthropic", err, credentials.apiKey);
    }
  }

  public async healthCheck(
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): Promise<ProviderHealthResult> {
    const start = performance.now();
    try {
      await this.listModels(credentials, signal);
      return {
        ok: true,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
      };
    } catch (err) {
      const normalized = normalizeProviderError("anthropic", err, credentials.apiKey);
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
    let finishReason: FinishReason = "unknown";
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    const toolBlocks = new Map<number, { id: string; name: string; jsonBuf: string }>();

    try {
      const client = await this.createClient(credentials);
      const converted = toAnthropicMessages(request.messages);
      const systemText = [request.systemPrompt, ...converted.systemParts].filter(Boolean).join("\n\n");

      const tools: Tool[] | undefined = request.tools?.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: {
          type: "object" as const,
          ...t.inputSchema,
        },
      }));

      const stream = await client.messages.create(
        {
          model: request.model,
          max_tokens: request.maxTokens ?? 4096,
          messages: converted.messages,
          stream: true,
          ...(systemText ? { system: systemText } : {}),
          ...(tools && tools.length > 0 ? { tools } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.thinkingBudgetTokens !== undefined
            ? {
                thinking: {
                  type: "enabled" as const,
                  budget_tokens: request.thinkingBudgetTokens,
                },
              }
            : {}),
        },
        signal ? { signal } : undefined,
      );

      for await (const event of stream) {
        if (event.type === "message_start") {
          inputTokens = event.message.usage.input_tokens ?? 0;
          cachedInputTokens = event.message.usage.cache_read_input_tokens ?? 0;
          yield {
            type: "response.start",
            provider: "anthropic",
            model: event.message.model || request.model,
            responseId: event.message.id,
          };
        } else if (event.type === "content_block_start") {
          if (event.content_block.type === "tool_use") {
            toolBlocks.set(event.index, {
              id: event.content_block.id,
              name: event.content_block.name,
              jsonBuf: "",
            });
            streamedAnyToken = true;
            yield {
              type: "tool_call.start",
              index: event.index,
              id: event.content_block.id,
              name: event.content_block.name,
            };
          }
        } else if (event.type === "content_block_delta") {
          if (event.delta.type === "text_delta") {
            streamedAnyToken = true;
            yield { type: "text.delta", delta: event.delta.text };
          } else if (event.delta.type === "thinking_delta") {
            streamedAnyToken = true;
            yield { type: "thinking.delta", delta: event.delta.thinking };
          } else if (event.delta.type === "input_json_delta") {
            const tb = toolBlocks.get(event.index);
            if (tb) {
              tb.jsonBuf += event.delta.partial_json;
              streamedAnyToken = true;
              yield {
                type: "tool_call.delta",
                index: event.index,
                argumentsDelta: event.delta.partial_json,
              };
            }
          }
        } else if (event.type === "content_block_stop") {
          const tb = toolBlocks.get(event.index);
          if (tb) {
            yield {
              type: "tool_call.done",
              index: event.index,
              id: tb.id,
              name: tb.name,
              input: safeJsonParseObject(tb.jsonBuf),
            };
            toolBlocks.delete(event.index);
          }
        } else if (event.type === "message_delta") {
          finishReason = mapStopReason(event.delta.stop_reason);
          outputTokens = event.usage.output_tokens ?? outputTokens;
        }
      }

      yield {
        type: "usage",
        usage: {
          inputTokens,
          outputTokens,
          cachedInputTokens,
          reasoningTokens: 0,
        },
      };
      yield { type: "response.done", finishReason };
    } catch (err) {
      if (signal?.aborted) {
        yield { type: "response.done", finishReason: "cancelled" };
        return;
      }
      yield {
        type: "error",
        error: normalizeProviderError("anthropic", err, credentials.apiKey),
        streamedAnyToken,
      };
    }
  }
}
