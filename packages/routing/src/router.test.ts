import { describe, expect, it } from "vitest";
import { appError } from "@nexvision/shared";
import type {
  AIProviderAdapter,
  ProviderChatRequest,
  ProviderDispatchCredentials,
  ProviderSlug,
  ProviderStreamEvent,
} from "@nexvision/providers";
import { ModelRegistry } from "./catalog.js";
import { InMemoryCircuitBreaker } from "./circuitBreaker.js";
import { computeBackoffMs, InMemoryLatencyTracker, ModelRouter } from "./router.js";

const makeStubAdapter = (
  slug: ProviderSlug,
  streamFn: (req: ProviderChatRequest) => AsyncIterable<ProviderStreamEvent>,
): AIProviderAdapter => ({
  slug,
  listModels: async () => [],
  detectCapabilities: () => ({
    streaming: true,
    tools: true,
    vision: true,
    reasoning: false,
    jsonMode: true,
    maxContextTokens: 128_000,
  }),
  streamChat: (req) => streamFn(req),
  healthCheck: async () => ({ ok: true, latencyMs: 1 }),
});

describe("ModelRouter, ModelRegistry & CircuitBreaker", () => {
  const resolveCreds = async (c: { provider: ProviderSlug }): Promise<ProviderDispatchCredentials> => ({
    provider: c.provider,
    apiKey: "test-key",
    baseUrl: "https://example.test",
  });

  it("enforces organization model policies and prevents silent privacy-boundary fallback", async () => {
    const registry = new ModelRegistry();
    const cb = new InMemoryCircuitBreaker();
    const adapters = new Map<ProviderSlug, AIProviderAdapter>([
      ["ollama", makeStubAdapter("ollama", async function* () {})],
      ["openai", makeStubAdapter("openai", async function* () {})],
    ]);
    const router = new ModelRouter(registry, adapters, cb);

    // Blocked by org policy
    await expect(
      router.selectCandidates({
        mode: "manual",
        primary: { provider: "openai", modelId: "gpt-4.1", credentialId: "c1" },
        availableCredentials: [],
        organizationPolicy: { blockedProviders: ["openai"] },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // Local Ollama must NEVER fallback silently to cloud OpenAI when allowCloudFallback is unset/false
    const localOnly = await router.selectCandidates({
      mode: "manual",
      primary: { provider: "ollama", modelId: "qwen3:8b", credentialId: "c_ol" },
      fallbackCandidates: [{ provider: "openai", modelId: "gpt-4.1", credentialId: "c_oa" }],
      availableCredentials: [],
    });
    expect(localOnly).toHaveLength(1);
    expect(localOnly[0]?.provider).toBe("ollama");

    // Explicitly opting into allowCloudFallback allows the fallback
    const withOptIn = await router.selectCandidates({
      mode: "manual",
      primary: { provider: "ollama", modelId: "qwen3:8b", credentialId: "c_ol" },
      fallbackCandidates: [{ provider: "openai", modelId: "gpt-4.1", credentialId: "c_oa" }],
      availableCredentials: [],
      organizationPolicy: { allowCloudFallback: true },
    });
    expect(withOptIn.map((c) => c.provider)).toEqual(["ollama", "openai"]);
  });

  it("selects models automatically by capability, cost, and observed latency", async () => {
    const registry = new ModelRegistry();
    const cb = new InMemoryCircuitBreaker();
    const latency = new InMemoryLatencyTracker();
    latency.recordLatency("openai", "gpt-4.1-mini", 900);
    latency.recordLatency("gemini", "gemini-2.5-flash", 150);

    const adapters = new Map<ProviderSlug, AIProviderAdapter>([
      ["openai", makeStubAdapter("openai", async function* () {})],
      ["gemini", makeStubAdapter("gemini", async function* () {})],
      ["anthropic", makeStubAdapter("anthropic", async function* () {})],
    ]);
    const router = new ModelRouter(registry, adapters, cb, latency);

    const costOrdered = await router.selectCandidates({
      mode: "auto",
      strategy: "cost",
      requirements: { reasoning: true, tools: true },
      availableCredentials: [
        { provider: "openai", modelId: "gpt-4.1-mini", credentialId: "c1" }, // reasoning=false -> filtered out
        { provider: "anthropic", modelId: "claude-sonnet-4-5", credentialId: "c2" },
        { provider: "gemini", modelId: "gemini-2.5-flash", credentialId: "c3" },
      ],
    });
    expect(costOrdered.map((c) => c.modelId)).toEqual(["gemini-2.5-flash", "claude-sonnet-4-5"]);
  });

  it("retries only before first token and falls back cleanly on pre-stream failures", async () => {
    const registry = new ModelRegistry();
    const cb = new InMemoryCircuitBreaker({ failureThreshold: 2, cooldownMs: 10_000 });
    let openaiAttempts = 0;

    const adapters = new Map<ProviderSlug, AIProviderAdapter>([
      [
        "openai",
        makeStubAdapter("openai", async function* () {
          openaiAttempts += 1;
          yield {
            type: "error",
            error: appError("PROVIDER_ERROR", "Upstream 503", 502, { retryable: true, details: { upstreamStatus: 503 } }),
            streamedAnyToken: false,
          };
        }),
      ],
      [
        "anthropic",
        makeStubAdapter("anthropic", async function* () {
          yield { type: "response.start", provider: "anthropic", model: "claude-sonnet-4-5" };
          yield { type: "text.delta", delta: "Recovered!" };
          yield { type: "response.done", finishReason: "stop" };
        }),
      ],
    ]);

    const router = new ModelRouter(registry, adapters, cb);
    const seen: Array<{ provider: ProviderSlug; type: string }> = [];

    for await (const item of router.streamWithRouting({
      routing: {
        mode: "manual",
        primary: { provider: "openai", modelId: "gpt-4.1", credentialId: "c1" },
        fallbackCandidates: [{ provider: "anthropic", modelId: "claude-sonnet-4-5", credentialId: "c2" }],
        availableCredentials: [],
        maxRetriesPerCandidate: 1,
      },
      chatRequest: { messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] },
      resolveCredentials: resolveCreds,
      sleepFn: async () => undefined,
    })) {
      seen.push({ provider: item.candidate.provider, type: item.event.type });
    }

    expect(openaiAttempts).toBe(2); // 1 initial + 1 pre-stream retry
    expect((await cb.getProviderStatus("openai")).state).toBe("OPEN");
    expect(seen).toEqual([
      { provider: "anthropic", type: "response.start" },
      { provider: "anthropic", type: "text.delta" },
      { provider: "anthropic", type: "response.done" },
    ]);
  });

  it("never retries or replays when an error occurs mid-stream after tokens have yielded", async () => {
    const registry = new ModelRegistry();
    const cb = new InMemoryCircuitBreaker();
    let anthropicCalled = false;

    const adapters = new Map<ProviderSlug, AIProviderAdapter>([
      [
        "openai",
        makeStubAdapter("openai", async function* () {
          yield { type: "response.start", provider: "openai", model: "gpt-4.1" };
          yield { type: "text.delta", delta: "Partial " };
          yield {
            type: "error",
            error: appError("PROVIDER_ERROR", "Stream dropped", 502, { retryable: true }),
            streamedAnyToken: true,
          };
        }),
      ],
      [
        "anthropic",
        makeStubAdapter("anthropic", async function* () {
          anthropicCalled = true;
          yield { type: "text.delta", delta: "Should not run" };
        }),
      ],
    ]);

    const router = new ModelRouter(registry, adapters, cb);
    const events: ProviderStreamEvent[] = [];
    for await (const item of router.streamWithRouting({
      routing: {
        mode: "manual",
        primary: { provider: "openai", modelId: "gpt-4.1", credentialId: "c1" },
        fallbackCandidates: [{ provider: "anthropic", modelId: "claude-sonnet-4-5", credentialId: "c2" }],
        availableCredentials: [],
        maxRetriesPerCandidate: 2,
      },
      chatRequest: { messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] },
      resolveCredentials: resolveCreds,
      sleepFn: async () => undefined,
    })) {
      events.push(item.event);
    }

    expect(anthropicCalled).toBe(false);
    expect(events.map((e) => e.type)).toEqual(["response.start", "text.delta", "error"]);
  });

  it("distinguishes model 404 unavailability from provider-wide availability and computes bounded backoff", async () => {
    const registry = new ModelRegistry();
    const cb = new InMemoryCircuitBreaker({ failureThreshold: 2 });
    const adapters = new Map<ProviderSlug, AIProviderAdapter>([
      [
        "openai",
        makeStubAdapter("openai", async function* (req) {
          if (req.model === "retired-model") {
            yield {
              type: "error",
              error: appError("PROVIDER_ERROR", "Model not found", 400, { retryable: false, details: { upstreamStatus: 404 } }),
              streamedAnyToken: false,
            };
            return;
          }
          yield { type: "text.delta", delta: "ok" };
          yield { type: "response.done", finishReason: "stop" };
        }),
      ],
    ]);

    const router = new ModelRouter(registry, adapters, cb);
    for await (const _ of router.streamWithRouting({
      routing: {
        mode: "manual",
        primary: { provider: "openai", modelId: "retired-model", credentialId: "c1" },
        fallbackCandidates: [{ provider: "openai", modelId: "gpt-4.1", credentialId: "c1" }],
        availableCredentials: [],
      },
      chatRequest: { messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] },
      resolveCredentials: resolveCreds,
      sleepFn: async () => undefined,
    })) {
      // consume
    }

    // Provider circuit remains CLOSED while retired-model is marked unavailable
    expect((await cb.getProviderStatus("openai")).state).toBe("CLOSED");
    expect(await cb.isModelAvailable("openai", "retired-model")).toBe(false);
    expect(await cb.isModelAvailable("openai", "gpt-4.1")).toBe(true);

    const b0 = computeBackoffMs(0, 200, 1000, () => 0.5);
    const b3 = computeBackoffMs(3, 200, 1000, () => 1);
    expect(b0).toBe(150);
    expect(b3).toBe(1000);
  });
});
