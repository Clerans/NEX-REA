import { GoogleGenAI, type Content, type Part, type Tool } from "@google/genai";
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

const mapGeminiFinishReason = (reason: string | undefined, hadToolCalls: boolean): FinishReason => {
  if (hadToolCalls && reason === "STOP") return "tool_calls";
  switch (reason) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "content_filter";
    default:
      return hadToolCalls ? "tool_calls" : "unknown";
  }
};

export const detectGeminiCapabilities = (modelId: string): ProviderCapabilities => {
  const lower = modelId.toLowerCase();
  const isThinking = lower.includes("2.5") || lower.includes("3") || lower.includes("thinking");
  return {
    streaming: true,
    tools: true,
    vision: true,
    reasoning: isThinking,
    jsonMode: true,
    maxContextTokens: lower.includes("1.5-pro") || lower.includes("2.5") ? 1_000_000 : 128_000,
  };
};

export const toGeminiContents = (
  messages: readonly CanonicalMessage[],
): { systemParts: string[]; contents: Content[] } => {
  const systemParts: string[] = [];
  const contents: Content[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      const txt = msg.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (txt) systemParts.push(txt);
      continue;
    }

    const parts: Part[] = [];
    for (const block of msg.content) {
      if (block.type === "text") {
        parts.push({ text: block.text });
      } else if (block.type === "image") {
        if (block.source.kind === "base64") {
          parts.push({
            inlineData: {
              mimeType: block.source.mediaType,
              data: block.source.data,
            },
          });
        } else {
          parts.push({
            fileData: {
              fileUri: block.source.url,
              mimeType: "image/jpeg",
            },
          });
        }
      } else if (block.type === "tool_use") {
        parts.push({
          functionCall: {
            id: block.id,
            name: block.name,
            args: block.input,
          },
        });
      } else if (block.type === "tool_result") {
        parts.push({
          functionResponse: {
            id: block.toolUseId,
            name: block.toolUseId,
            response: { output: block.content, isError: block.isError ?? false },
          },
        });
      }
    }

    contents.push({
      role: msg.role === "assistant" ? "model" : "user",
      parts,
    });
  }

  return { systemParts, contents };
};

export class GeminiProviderAdapter implements AIProviderAdapter {
  public readonly slug = "gemini" as const;

  constructor(private readonly guardOptions: EndpointGuardOptions = {}) {}

  private async createClient(credentials: ProviderDispatchCredentials): Promise<GoogleGenAI> {
    const { baseUrl } = await validateProviderDispatchCredentials(credentials, this.guardOptions);
    return new GoogleGenAI({
      apiKey: credentials.apiKey ?? "",
      httpOptions: {
        baseUrl,
        ...(credentials.timeoutMs !== undefined ? { timeout: credentials.timeoutMs } : {}),
        ...(credentials.extraHeaders ? { headers: credentials.extraHeaders } : {}),
      },
    });
  }

  public detectCapabilities(modelId: string): ProviderCapabilities {
    return detectGeminiCapabilities(modelId);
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
      const pager = await client.models.list({ config: { pageSize: 100 } });
      const models: ProviderModelDescriptor[] = [];
      for await (const m of pager) {
        const rawName = m.name ?? "";
        const id = rawName.startsWith("models/") ? rawName.slice("models/".length) : rawName;
        if (!id) continue;
        models.push({
          provider: "gemini",
          id,
          displayName: m.displayName || id,
          capabilities: {
            ...this.detectCapabilities(id),
            ...(typeof m.inputTokenLimit === "number" ? { maxContextTokens: m.inputTokenLimit } : {}),
          },
          isDynamic: true,
        });
      }
      return models;
    } catch (err) {
      throw normalizeProviderError("gemini", err, credentials.apiKey);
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
      const normalized = normalizeProviderError("gemini", err, credentials.apiKey);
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
    let rawFinishReason: string | undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    let reasoningTokens = 0;
    let toolCallIndex = 0;

    try {
      const client = await this.createClient(credentials);
      const converted = toGeminiContents(request.messages);
      const systemInstruction = [request.systemPrompt, ...converted.systemParts]
        .filter(Boolean)
        .join("\n\n");

      const tools: Tool[] | undefined =
        request.tools && request.tools.length > 0
          ? [
              {
                functionDeclarations: request.tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parametersJsonSchema: t.inputSchema,
                })),
              },
            ]
          : undefined;

      const stream = await client.models.generateContentStream({
        model: request.model,
        contents: converted.contents,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          ...(tools ? { tools } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.maxTokens !== undefined ? { maxOutputTokens: request.maxTokens } : {}),
          ...(request.responseFormat === "json" ? { responseMimeType: "application/json" } : {}),
          ...(request.thinkingBudgetTokens !== undefined
            ? { thinkingConfig: { thinkingBudget: request.thinkingBudgetTokens, includeThoughts: true } }
            : {}),
          ...(signal ? { abortSignal: signal } : {}),
        },
      });

      for await (const chunk of stream) {
        if (!started) {
          started = true;
          yield {
            type: "response.start",
            provider: "gemini",
            model: chunk.modelVersion || request.model,
          };
        }

        const candidate = chunk.candidates?.[0];
        if (candidate?.content?.parts) {
          for (const part of candidate.content.parts) {
            const anyPart = part as Part & { thought?: boolean };
            if (anyPart.text) {
              streamedAnyToken = true;
              if (anyPart.thought) {
                yield { type: "thinking.delta", delta: anyPart.text };
              } else {
                yield { type: "text.delta", delta: anyPart.text };
              }
            }
            if (part.functionCall) {
              hadToolCalls = true;
              streamedAnyToken = true;
              const idx = toolCallIndex++;
              const callId = part.functionCall.id || `gemini_call_${idx}`;
              const callName = part.functionCall.name || "unknown";
              const args = (part.functionCall.args ?? {}) as Record<string, unknown>;
              yield { type: "tool_call.start", index: idx, id: callId, name: callName };
              yield { type: "tool_call.done", index: idx, id: callId, name: callName, input: args };
            }
          }
        }

        if (candidate?.finishReason) {
          rawFinishReason = candidate.finishReason;
        }

        if (chunk.usageMetadata) {
          inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
          outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
          cachedInputTokens = chunk.usageMetadata.cachedContentTokenCount ?? cachedInputTokens;
          reasoningTokens = chunk.usageMetadata.thoughtsTokenCount ?? reasoningTokens;
        }
      }

      yield {
        type: "usage",
        usage: {
          inputTokens,
          outputTokens,
          cachedInputTokens,
          reasoningTokens,
        },
      };
      yield {
        type: "response.done",
        finishReason: mapGeminiFinishReason(rawFinishReason, hadToolCalls),
      };
    } catch (err) {
      if (signal?.aborted) {
        yield { type: "response.done", finishReason: "cancelled" };
        return;
      }
      yield {
        type: "error",
        error: normalizeProviderError("gemini", err, credentials.apiKey),
        streamedAnyToken,
      };
    }
  }
}
