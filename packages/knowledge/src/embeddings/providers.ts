import { createSsrfSafeFetch, validateProviderDispatchCredentials } from "@nexvision/providers";
import { KnowledgeError } from "../errors.js";
import {
  normalizeL2,
  type EmbeddingProvider,
  type EmbedRequest,
  type EmbedResponse,
} from "./contracts.js";

export interface EmbeddingAdapterOptions {
  readonly allowLocalProviderUrls?: boolean;
  readonly testAllowHttpLocalhost?: boolean;
}

const toSsrfPolicy = (options: EmbeddingAdapterOptions, timeoutMs: number) => ({
  ...(options.testAllowHttpLocalhost ? { allowHttp: true, allowLocalhost: true } : {}),
  ...(options.allowLocalProviderUrls ? { allowLocalhost: true } : {}),
  timeoutMs,
});

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  public readonly slug = "openai" as const;
  public readonly defaultModel = "text-embedding-3-small";

  constructor(private readonly options: EmbeddingAdapterOptions = {}) {}

  public async embed(request: EmbedRequest): Promise<EmbedResponse> {
    if (request.texts.length === 0) {
      return { provider: "openai", model: request.model, dimensions: 0, vectors: [], inputTokens: 0 };
    }
    const baseUrl = (request.credentials.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    await validateProviderDispatchCredentials(
      {
        provider: "openai",
        apiKey: request.credentials.apiKey,
        baseUrl,
        ...(request.credentials.timeoutMs ? { timeoutMs: request.credentials.timeoutMs } : {}),
      },
      this.options,
    );

    const safeFetch = createSsrfSafeFetch(toSsrfPolicy(this.options, request.credentials.timeoutMs ?? 20_000));
    const body: Record<string, unknown> = {
      model: request.model || this.defaultModel,
      input: request.texts,
    };
    if (request.dimensions) body.dimensions = request.dimensions;

    const res = await safeFetch(`${baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(request.credentials.apiKey ? { Authorization: `Bearer ${request.credentials.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new KnowledgeError(
        "PROVIDER_ERROR",
        `OpenAI embedding request failed (${res.status}): ${errText.slice(0, 240)}`,
        502,
      );
    }

    const parsed = (await res.json()) as {
      model?: string;
      data?: Array<{ index: number; embedding: number[] }>;
      usage?: { prompt_tokens?: number };
    };
    const sorted = [...(parsed.data ?? [])].sort((a, b) => a.index - b.index);
    const vectors = sorted.map((d) => normalizeL2(d.embedding));
    const dimensions = vectors[0]?.length ?? 0;

    return {
      provider: "openai",
      model: parsed.model ?? (request.model || this.defaultModel),
      dimensions,
      vectors,
      inputTokens: parsed.usage?.prompt_tokens ?? 0,
    };
  }
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
  public readonly slug = "gemini" as const;
  public readonly defaultModel = "text-embedding-004";

  constructor(private readonly options: EmbeddingAdapterOptions = {}) {}

  public async embed(request: EmbedRequest): Promise<EmbedResponse> {
    if (request.texts.length === 0) {
      return { provider: "gemini", model: request.model, dimensions: 0, vectors: [], inputTokens: 0 };
    }
    const baseUrl = (
      request.credentials.baseUrl || "https://generativelanguage.googleapis.com/v1beta"
    ).replace(/\/+$/, "");
    await validateProviderDispatchCredentials(
      {
        provider: "gemini",
        apiKey: request.credentials.apiKey,
        baseUrl,
      },
      this.options,
    );

    const safeFetch = createSsrfSafeFetch(toSsrfPolicy(this.options, request.credentials.timeoutMs ?? 20_000));
    const model = request.model || this.defaultModel;
    const modelPath = model.startsWith("models/") ? model : `models/${model}`;
    const res = await safeFetch(`${baseUrl}/${modelPath}:batchEmbedContents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(request.credentials.apiKey ? { "x-goog-api-key": request.credentials.apiKey } : {}),
      },
      body: JSON.stringify({
        requests: request.texts.map((text) => ({
          model: modelPath,
          content: { parts: [{ text }] },
        })),
      }),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new KnowledgeError(
        "PROVIDER_ERROR",
        `Gemini embedding request failed (${res.status}): ${errText.slice(0, 240)}`,
        502,
      );
    }

    const parsed = (await res.json()) as {
      embeddings?: Array<{ values: number[] }>;
    };
    const vectors = (parsed.embeddings ?? []).map((e) => normalizeL2(e.values));
    return {
      provider: "gemini",
      model,
      dimensions: vectors[0]?.length ?? 0,
      vectors,
      inputTokens: 0,
    };
  }
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
  public readonly slug = "ollama" as const;
  public readonly defaultModel = "nomic-embed-text";

  constructor(private readonly options: EmbeddingAdapterOptions = {}) {}

  public async embed(request: EmbedRequest): Promise<EmbedResponse> {
    if (request.texts.length === 0) {
      return { provider: "ollama", model: request.model, dimensions: 0, vectors: [], inputTokens: 0 };
    }
    const baseUrl = (request.credentials.baseUrl || "http://127.0.0.1:11434").replace(/\/+$/, "");
    await validateProviderDispatchCredentials(
      {
        provider: "ollama",
        apiKey: request.credentials.apiKey,
        baseUrl,
      },
      this.options,
    );

    const safeFetch = createSsrfSafeFetch({
      ...toSsrfPolicy(this.options, request.credentials.timeoutMs ?? 25_000),
      allowHttp: true,
    });
    const model = request.model || this.defaultModel;
    const res = await safeFetch(`${baseUrl}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input: request.texts,
      }),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new KnowledgeError(
        "PROVIDER_ERROR",
        `Ollama embedding request failed (${res.status}): ${errText.slice(0, 240)}`,
        502,
      );
    }

    const parsed = (await res.json()) as {
      model?: string;
      embeddings?: number[][];
      prompt_eval_count?: number;
    };
    const vectors = (parsed.embeddings ?? []).map((v) => normalizeL2(v));
    return {
      provider: "ollama",
      model: parsed.model ?? model,
      dimensions: vectors[0]?.length ?? 0,
      vectors,
      inputTokens: parsed.prompt_eval_count ?? 0,
    };
  }
}

export function createEmbeddingProviders(options: EmbeddingAdapterOptions = {}): ReadonlyMap<string, EmbeddingProvider> {
  return new Map<string, EmbeddingProvider>([
    ["openai", new OpenAIEmbeddingProvider(options)],
    ["gemini", new GeminiEmbeddingProvider(options)],
    ["ollama", new OllamaEmbeddingProvider(options)],
  ]);
}
