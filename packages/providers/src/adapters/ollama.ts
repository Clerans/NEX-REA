import { Ollama, type Message as OllamaMessage, type Tool as OllamaTool } from "ollama";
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
import { normalizeProviderError } from "../errors.js";
import {
  validateProviderDispatchCredentials,
  type EndpointGuardOptions,
} from "../security/endpointGuard.js";
import { createSsrfSafeFetch } from "../security/ssrfFetch.js";

const mapDoneReason = (reason: string | undefined, hadToolCalls: boolean): FinishReason => {
  if (hadToolCalls) return "tool_calls";
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    default:
      return "stop";
  }
};

export const detectOllamaCapabilities = (modelId: string): ProviderCapabilities => {
  const lower = modelId.toLowerCase();
  return {
    streaming: true,
    tools: true,
    vision: lower.includes("llava") || lower.includes("vision") || lower.includes("qwen2.5vl") || lower.includes("gemma3"),
    reasoning: lower.includes("r1") || lower.includes("qwq") || lower.includes("deepseek"),
    jsonMode: true,
    maxContextTokens: null,
  };
};

export const toOllamaMessages = (request: ProviderChatRequest): OllamaMessage[] => {
  const out: OllamaMessage[] = [];
  if (request.systemPrompt) {
    out.push({ role: "system", content: request.systemPrompt });
  }

  for (const msg of request.messages) {
    out.push(convertOllamaMessage(msg));
  }
  return out;
};

const convertOllamaMessage = (msg: CanonicalMessage): OllamaMessage => {
  const texts = msg.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  const images = msg.content
    .filter((b) => b.type === "image" && b.source.kind === "base64")
    .map((b) => (b.type === "image" && b.source.kind === "base64" ? b.source.data : ""));
  const toolUses = msg.content.filter((b) => b.type === "tool_use");
  const toolResults = msg.content.filter((b) => b.type === "tool_result");

  if (msg.role === "tool" || toolResults.length > 0) {
    return {
      role: "tool",
      content: toolResults.map((r) => r.content).join("\n") || texts,
    };
  }

  return {
    role: msg.role,
    content: texts,
    ...(images.length > 0 ? { images } : {}),
    ...(msg.role === "assistant" && toolUses.length > 0
      ? {
          tool_calls: toolUses.map((tu) => ({
            function: {
              name: tu.name,
              arguments: tu.input,
            },
          })),
        }
      : {}),
  };
};

export class OllamaProviderAdapter implements AIProviderAdapter {
  public readonly slug = "ollama" as const;

  constructor(private readonly guardOptions: EndpointGuardOptions = {}) {}

  private async createClient(credentials: ProviderDispatchCredentials): Promise<Ollama> {
    const { baseUrl } = await validateProviderDispatchCredentials(credentials, this.guardOptions);
    const allowLocal = this.guardOptions.allowLocalProviderUrls ?? true;

    const safeFetch = createSsrfSafeFetch({
      allowHttp: allowLocal,
      allowLocalhost: allowLocal,
      ...(credentials.timeoutMs !== undefined ? { timeoutMs: credentials.timeoutMs } : {}),
      ...(credentials.maxResponseBytes !== undefined ? { maxResponseBytes: credentials.maxResponseBytes } : {}),
      ...(this.guardOptions.dnsResolver !== undefined ? { dnsResolver: this.guardOptions.dnsResolver } : {}),
    });

    return new Ollama({
      host: baseUrl,
      fetch: safeFetch,
      ...(credentials.extraHeaders ? { headers: credentials.extraHeaders } : {}),
    });
  }

  public detectCapabilities(modelId: string): ProviderCapabilities {
    return detectOllamaCapabilities(modelId);
  }

  public async listModels(
    credentials: ProviderDispatchCredentials,
    signal?: AbortSignal,
  ): Promise<readonly ProviderModelDescriptor[]> {
    try {
      if (signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      const client = await this.createClient(credentials);
      const listRes = await client.list();
      return listRes.models.map((m) => ({
        provider: "ollama" as const,
        id: m.name,
        displayName: m.name,
        capabilities: this.detectCapabilities(m.name),
        isDynamic: true,
      }));
    } catch (err) {
      throw normalizeProviderError("ollama", err, credentials.apiKey);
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
      const normalized = normalizeProviderError("ollama", err, credentials.apiKey);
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
    let hadToolCalls = false;
    let doneReason: string | undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let toolIdx = 0;

    let client: Ollama | null = null;
    const onAbort = () => {
      client?.abort();
    };

    try {
      client = await this.createClient(credentials);
      if (signal) {
        if (signal.aborted) {
          yield { type: "response.done", finishReason: "cancelled" };
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const tools: OllamaTool[] | undefined = request.tools?.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema as NonNullable<OllamaTool["function"]["parameters"]>,
        },
      }));

      const stream = await client.chat({
        model: request.model,
        messages: toOllamaMessages(request),
        stream: true,
        ...(tools && tools.length > 0 ? { tools } : {}),
        ...(request.responseFormat === "json" ? { format: "json" } : {}),
        options: {
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.maxTokens !== undefined ? { num_predict: request.maxTokens } : {}),
        },
      });

      for await (const chunk of stream) {
        if (!started) {
          started = true;
          yield {
            type: "response.start",
            provider: "ollama",
            model: chunk.model || request.model,
          };
        }

        const msg = chunk.message as OllamaMessage & { thinking?: string };
        if (msg.thinking) {
          streamedAnyToken = true;
          yield { type: "thinking.delta", delta: msg.thinking };
        }
        if (msg.content) {
          streamedAnyToken = true;
          yield { type: "text.delta", delta: msg.content };
        }
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          hadToolCalls = true;
          for (const tc of msg.tool_calls) {
            const idx = toolIdx++;
            const id = `ollama_call_${idx}`;
            streamedAnyToken = true;
            yield { type: "tool_call.start", index: idx, id, name: tc.function.name };
            yield {
              type: "tool_call.done",
              index: idx,
              id,
              name: tc.function.name,
              input: tc.function.arguments ?? {},
            };
          }
        }

        if (chunk.done) {
          doneReason = chunk.done_reason;
          inputTokens = chunk.prompt_eval_count ?? 0;
          outputTokens = chunk.eval_count ?? 0;
        }
      }

      yield {
        type: "usage",
        usage: {
          inputTokens,
          outputTokens,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        },
      };
      yield {
        type: "response.done",
        finishReason: mapDoneReason(doneReason, hadToolCalls),
      };
    } catch (err) {
      if (signal?.aborted) {
        yield { type: "response.done", finishReason: "cancelled" };
        return;
      }
      yield {
        type: "error",
        error: normalizeProviderError("ollama", err, credentials.apiKey),
        streamedAnyToken,
      };
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }
}
