import type { ProviderSlug } from "@nexvision/providers";
import { KnowledgeError } from "../errors.js";

export interface EmbeddingCredentials {
  readonly provider: ProviderSlug;
  readonly apiKey: string | null;
  readonly baseUrl: string;
  readonly timeoutMs?: number;
}

export interface EmbedRequest {
  readonly texts: readonly string[];
  readonly model: string;
  readonly credentials: EmbeddingCredentials;
  readonly dimensions?: number;
  readonly signal?: AbortSignal;
}

export interface EmbedResponse {
  readonly provider: ProviderSlug;
  readonly model: string;
  readonly dimensions: number;
  readonly vectors: readonly number[][];
  readonly inputTokens: number;
}

export interface EmbeddingProvider {
  readonly slug: ProviderSlug;
  readonly defaultModel: string;
  embed(request: EmbedRequest): Promise<EmbedResponse>;
}

export function normalizeL2(vector: readonly number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    const v = vector[i] ?? 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0 || !Number.isFinite(norm)) {
    return vector.map(() => 0);
  }
  return vector.map((v) => v / norm);
}

export function formatPgVectorLiteral(vector: readonly number[]): string {
  for (let i = 0; i < vector.length; i++) {
    if (!Number.isFinite(vector[i])) {
      throw new KnowledgeError("VALIDATION_ERROR", "Embedding vector contains non-finite value.", 400);
    }
  }
  return `[${vector.join(",")}]`;
}
