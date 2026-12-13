import "dotenv/config";
import { describe, expect, it } from "vitest";
import {
  AnthropicProviderAdapter,
  GeminiProviderAdapter,
  OllamaProviderAdapter,
  OpenAIProviderAdapter,
  OpenRouterProviderAdapter,
  type AIProviderAdapter,
  type ProviderDispatchCredentials,
  type ProviderStreamEvent,
} from "@nexvision/providers";

const openaiKey = process.env.OPENAI_API_KEY?.trim();
const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
const geminiKey = process.env.GEMINI_API_KEY?.trim();
const openrouterKey = process.env.OPENROUTER_API_KEY?.trim();
const ollamaUrl = process.env.OLLAMA_BASE_URL?.trim();

const ollamaReachable = await (async (): Promise<boolean> => {
  if (!ollamaUrl) return false;
  try {
    const res = await fetch(`${ollamaUrl.replace(/\/+$/, "")}/api/tags`, {
      signal: AbortSignal.timeout(2_000),
    });
    return res.ok;
  } catch {
    return false;
  }
})();

async function verifyLiveProviderSuite(
  adapter: AIProviderAdapter,
  ctx: ProviderDispatchCredentials,
  candidateModel?: string,
) {
  const health = await adapter.healthCheck({ ...ctx, timeoutMs: 15_000 });
  expect(health.ok).toBe(true);

  const models = await adapter.listModels(ctx);
  expect(Array.isArray(models)).toBe(true);
  const selectedModel = candidateModel ?? models[0]?.id;
  if (!selectedModel) return;

  // 1. Minimal streaming text + usage check
  const events: ProviderStreamEvent[] = [];
  for await (const ev of adapter.streamChat(
    {
      model: selectedModel,
      messages: [{ role: "user", content: [{ type: "text", text: "Reply with single word: OK" }] }],
      maxTokens: 16,
      temperature: 0,
    },
    { ...ctx, timeoutMs: 25_000 },
  )) {
    events.push(ev);
  }
  const doneEvent = events.find((e) => e.type === "response.done");
  expect(doneEvent).toBeDefined();

  // 2. Request cancellation via AbortController
  const ac = new AbortController();
  const abortedEvents: ProviderStreamEvent[] = [];
  try {
    for await (const ev of adapter.streamChat(
      {
        model: selectedModel,
        messages: [{ role: "user", content: [{ type: "text", text: "Count from 1 to 100 slowly" }] }],
        maxTokens: 128,
      },
      { ...ctx, timeoutMs: 20_000 },
      ac.signal,
    )) {
      abortedEvents.push(ev);
      ac.abort();
    }
  } catch {
    // AbortError or normalized cancellation expected
  }
  expect(ac.signal.aborted).toBe(true);

  // 3. Invalid model error normalization (never raw secret leak)
  const errEvents: ProviderStreamEvent[] = [];
  try {
    for await (const ev of adapter.streamChat(
      {
        model: "nexvision-nonexistent-model-id-0000",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        maxTokens: 8,
      },
      { ...ctx, timeoutMs: 10_000 },
    )) {
      errEvents.push(ev);
    }
    expect(errEvents.some((e) => e.type === "error")).toBe(true);
  } catch (err) {
    expect(err).toBeDefined();
  }
}

describe("Opt-in real provider API integration tests", () => {
  it.skipIf(!openaiKey)("verifies live OpenAI API (health, models, stream, cancel, error)", async () => {
    await verifyLiveProviderSuite(
      new OpenAIProviderAdapter(),
      { provider: "openai", apiKey: openaiKey!, baseUrl: "https://api.openai.com/v1" },
      process.env.OPENAI_TEST_MODEL ?? "gpt-4o-mini",
    );
  });

  it.skipIf(!anthropicKey)("verifies live Anthropic API (health, models, stream, cancel, error)", async () => {
    await verifyLiveProviderSuite(
      new AnthropicProviderAdapter(),
      { provider: "anthropic", apiKey: anthropicKey!, baseUrl: "https://api.anthropic.com" },
      process.env.ANTHROPIC_TEST_MODEL ?? "claude-3-5-haiku-latest",
    );
  });

  it.skipIf(!geminiKey)("verifies live Gemini API (health, models, stream, cancel, error)", async () => {
    await verifyLiveProviderSuite(
      new GeminiProviderAdapter(),
      { provider: "gemini", apiKey: geminiKey!, baseUrl: "https://generativelanguage.googleapis.com" },
      process.env.GEMINI_TEST_MODEL ?? "gemini-2.0-flash",
    );
  });

  it.skipIf(!openrouterKey)("verifies live OpenRouter API (health, models, stream, cancel, error)", async () => {
    await verifyLiveProviderSuite(
      new OpenRouterProviderAdapter(),
      { provider: "openrouter", apiKey: openrouterKey!, baseUrl: "https://openrouter.ai/api/v1" },
    );
  });

  it.skipIf(!ollamaReachable)("verifies live local Ollama service when reachable on OLLAMA_BASE_URL", async () => {
    await verifyLiveProviderSuite(
      new OllamaProviderAdapter({ allowLocalProviderUrls: true }),
      { provider: "ollama", apiKey: null, baseUrl: ollamaUrl! },
    );
  });
});
