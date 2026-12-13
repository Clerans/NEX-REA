import OpenAI from "openai";
import type {
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions/completions.js";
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

const mapFinishReason = (reason: string | null | undefined): FinishReason => {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "unknown";
  }
};

export const detectOpenAiCapabilities = (modelId: string): ProviderCapabilities => {
  const lower = modelId.toLowerCase();
  const isReasoning =
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4") ||
    lower.includes("gpt-5");
  const supportsVision =
    lower.includes("gpt-4o") ||
    lower.includes("gpt-4.1") ||
    lower.includes("gpt-5") ||
    lower.includes("o3") ||
    lower.includes("o4") ||
    lower.includes("vision");

  return {
    streaming: true,
    tools: true,
    vision: supportsVision,
    reasoning: isReasoning,
    jsonMode: true,
    maxContextTokens: lower.includes("gpt-4.1") || lower.includes("gpt-5") ? 1_000_000 : 128_000,
  };
};

export const toOpenAiMessages = (
  request: ProviderChatRequest,
): ChatCompletionMessageParam[] => {
  const out: ChatCompletionMessageParam[] = [];
  if (request.systemPrompt) {
    out.push({ role: "system", content: request.systemPrompt });
  }

  for (const msg of request.messages) {
    out.push(...convertCanonicalMessage(msg));
  }
  return out;
};

const convertCanonicalMessage = (msg: CanonicalMessage): ChatCompletionMessageParam[] => {
  if (msg.role === "system") {
    const text = msg.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    return [{ role: "system", content: text }];
  }

  if (msg.role === "tool") {
    const results = msg.content.filter((b) => b.type === "tool_result");
    if (results.length > 0) {
      return results.map((r) => ({
        role: "tool" as const,
        tool_call_id: r.toolUseId,
        content: r.content,
      }));
    }
    const text = msg.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    return [{ role: "tool", tool_call_id: msg.toolCallId ?? "unknown", content: text }];
  }

  if (msg.role === "assistant") {
    const text = msg.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    const toolUses = msg.content.filter((b) => b.type === "tool_use");
    return [
      {
        role: "assistant",
        content: text || null,
        ...(toolUses.length > 0
          ? {
              tool_calls: toolUses.map((tu) => ({
                id: tu.id,
                type: "function" as const,
                function: {
                  name: tu.name,
                  arguments: JSON.stringify(tu.input),
                },
              })),
            }
          : {}),
      },
    ];
  }

  // User message (possibly multimodal)
  const hasImage = msg.content.some((b) => b.type === "image");
  const toolResults = msg.content.filter((b) => b.type === "tool_result");
  if (toolResults.length > 0 && !hasImage && !msg.content.some((b) => b.type === "text")) {
    return toolResults.map((r) => ({
      role: "tool" as const,
      tool_call_id: r.toolUseId,
      content: r.content,
    }));
  }

  if (!hasImage) {
    const text = msg.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    return [{ role: "user", content: text }];
  }

  const parts: ChatCompletionContentPart[] = [];
  for (const block of msg.content) {
    if (block.type === "text") {
      parts.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      const url =
        block.source.kind === "url"
          ? block.source.url
          : `data:${block.source.mediaType};base64,${block.source.data}`;
      parts.push({ type: "image_url", image_url: { url } });
    }
  }
  return [{ role: "user", content: parts }];
};

export class OpenAIProviderAdapter implements AIProviderAdapter {
  public readonly slug = "openai" as const;

  constructor(private readonly guardOptions: EndpointGuardOptions = {}) {}

  private async createClient(credentials: ProviderDispatchCredentials): Promise<OpenAI> {
    const { baseUrl } = await validateProviderDispatchCredentials(credentials, this.guardOptions);
    const isLocalTest = this.guardOptions.testAllowHttpLocalhost === true && baseUrl.startsWith("http://127.0.0.1");
    const safeFetch = createSsrfSafeFetch({
      allowHttp: isLocalTest,
      allowLocalhost: isLocalTest,
      ...(credentials.timeoutMs !== undefined ? { timeoutMs: credentials.timeoutMs } : {}),
      ...(credentials.maxResponseBytes !== undefined ? { maxResponseBytes: credentials.maxResponseBytes } : {}),
      ...(this.guardOptions.dnsResolver !== undefined ? { dnsResolver: this.guardOptions.dnsResolver } : {}),
    });

    return new OpenAI({
      apiKey: credentials.apiKey ?? "",
      baseURL: baseUrl,
      maxRetries: 0,
      timeout: credentials.timeoutMs ?? 60_000,
      fetch: safeFetch,
      ...(credentials.extraHeaders ? { defaultHeaders: credentials.extraHeaders } : {}),
    });
  }

  public detectCapabilities(modelId: string): ProviderCapabilities {
    return detectOpenAiCapabilities(modelId);
  }

  public async listModels(
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): Promise<readonly ProviderModelDescriptor[]> {
    try {
      const client = await this.createClient(credentials);
      const page = await client.models.list(signal ? { signal } : undefined);
      return page.data.map((m) => ({
        provider: "openai" as const,
        id: m.id,
        displayName: m.id,
        capabilities: this.detectCapabilities(m.id),
        isDynamic: true,
      }));
    } catch (err) {
      throw normalizeProviderError("openai", err, credentials.apiKey);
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
      const normalized = normalizeProviderError("openai", err, credentials.apiKey);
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
    const toolBuffers = new Map<number, { id: string; name: string; args: string }>();
    let finishReason: FinishReason = "unknown";
    let started = false;

    try {
      const client = await this.createClient(credentials);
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
          ...(request.responseFormat === "json" ? { response_format: { type: "json_object" } } : {}),
        },
        signal ? { signal } : undefined,
      );

      for await (const chunk of stream) {
        if (!started) {
          started = true;
          yield {
            type: "response.start",
            provider: "openai",
            model: chunk.model || request.model,
            ...(chunk.id ? { responseId: chunk.id } : {}),
          };
        }

        const choice = chunk.choices[0];
        if (choice) {
          const delta = choice.delta as {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };

          if (delta.reasoning_content) {
            streamedAnyToken = true;
            yield { type: "thinking.delta", delta: delta.reasoning_content };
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
                  id: tc.id ?? `call_${tc.index}`,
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
          yield {
            type: "usage",
            usage: {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
              cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
              reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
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
        error: normalizeProviderError("openai", err, credentials.apiKey),
        streamedAnyToken,
      };
    }
  }
}
