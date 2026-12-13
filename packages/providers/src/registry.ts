import type { AIProviderAdapter, ProviderSlug } from "./contracts.js";
import type { EndpointGuardOptions } from "./security/endpointGuard.js";
import { OpenAIProviderAdapter } from "./adapters/openai.js";
import { AnthropicProviderAdapter } from "./adapters/anthropic.js";
import { GeminiProviderAdapter } from "./adapters/gemini.js";
import { OpenRouterProviderAdapter } from "./adapters/openrouter.js";
import { OllamaProviderAdapter } from "./adapters/ollama.js";

export type ProviderAdapterRegistry = ReadonlyMap<ProviderSlug, AIProviderAdapter>;

export const createProviderAdapterRegistry = (
  guardOptions: EndpointGuardOptions = {},
): ProviderAdapterRegistry => {
  const adapters: AIProviderAdapter[] = [
    new OpenAIProviderAdapter(guardOptions),
    new AnthropicProviderAdapter(guardOptions),
    new GeminiProviderAdapter(guardOptions),
    new OpenRouterProviderAdapter(guardOptions),
    new OllamaProviderAdapter(guardOptions),
  ];
  return new Map(adapters.map((a) => [a.slug, a]));
};
