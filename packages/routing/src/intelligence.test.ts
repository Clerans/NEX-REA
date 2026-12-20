import { describe, expect, it } from "vitest";
import {
  checkContextWindow,
  classifyTask,
  DEFAULT_NORMALIZED_CAPABILITIES,
  estimateContextTokens,
  evaluateModelCapabilities,
  ProviderHealthTracker,
  reduceContextToFit,
  resolveEffectiveRoutingPolicy,
  selectOptimalModel,
  type NormalizedModelCapability,
} from "./index.js";

describe("@nexvision/routing Stage 4 Model Intelligence", () => {
  it("keeps unknown capabilities fail-closed when strictly required", () => {
    const unknownCap: NormalizedModelCapability = {
      ...DEFAULT_NORMALIZED_CAPABILITIES[0]!,
      provider: "ollama",
      modelId: "llama3.3-custom",
      toolCalling: null,
      audioInput: null,
    };
    const res = evaluateModelCapabilities(unknownCap, { toolCalling: true });
    expect(res.matched).toBe(false);
    expect(res.unknownCapabilities).toContain("toolCalling");
  });

  it("classifies tasks deterministically without external LLM calls", () => {
    expect(classifyTask({ hasImages: true }).category).toBe("MULTIMODAL");
    expect(classifyTask({ requiresStructuredOutput: true }).category).toBe("STRUCTURED_OUTPUT");
    expect(classifyTask({ agentProfileSlug: "software-engineering-agent" }).category).toBe("CODING");
    expect(classifyTask({ promptHint: "Fix bug in TypeScript stack trace" }).category).toBe("DEBUGGING");
    expect(classifyTask({ promptHint: "Hello there" }).category).toBe("GENERAL_CHAT");
  });

  it("estimates context tokens and reduces retrieved/history before overflowing while preserving system prompt", () => {
    const est = estimateContextTokens({
      systemPrompt: "You are NEXVISION AI.",
      userInput: "Explain this.",
      retrievedExcerpts: ["chunk ".repeat(400), "chunk2 ".repeat(400)],
      historyTexts: ["old turn ".repeat(300)],
      expectedOutputTokens: 1024,
    });
    expect(est.totalInputTokens).toBeGreaterThan(500);
    expect(checkContextWindow({ estimate: est, inputContextLimit: 100, maxOutputTokens: 2048 }).fits).toBe(false);

    const reduced = reduceContextToFit({
      systemPrompt: "You are NEXVISION AI.",
      userInput: "Explain this.",
      retrievedExcerpts: ["chunk ".repeat(400), "chunk2 ".repeat(400)],
      historyTexts: ["old turn ".repeat(300)],
      maxInputTokens: 200,
    });
    expect(reduced.droppedRetrievedCount).toBe(2);
    expect(reduced.droppedHistoryCount).toBe(1);
    expect(reduced.resultingInputTokens).toBeLessThanOrEqual(200);
  });

  it("distinguishes credential auth failures from provider infrastructure outages", () => {
    const tracker = new ProviderHealthTracker(60_000, 50, 3);
    const now = Date.now();
    tracker.recordSample("openai", "gpt-4.1", { outcome: "AUTH_FAILURE", latencyMs: 50, timestampMs: now });
    tracker.recordSample("openai", "gpt-4.1", { outcome: "AUTH_FAILURE", latencyMs: 55, timestampMs: now });
    tracker.recordSample("openai", "gpt-4.1", { outcome: "AUTH_FAILURE", latencyMs: 60, timestampMs: now });
    expect(tracker.getSummary("openai", "gpt-4.1", now).healthState).toBe("HEALTHY");

    tracker.recordSample("anthropic", "claude-sonnet-4-5", { outcome: "TIMEOUT", latencyMs: 10000, timestampMs: now });
    tracker.recordSample("anthropic", "claude-sonnet-4-5", { outcome: "SERVER_ERROR", latencyMs: 500, timestampMs: now });
    tracker.recordSample("anthropic", "claude-sonnet-4-5", { outcome: "TIMEOUT", latencyMs: 10000, timestampMs: now });
    expect(tracker.getSummary("anthropic", "claude-sonnet-4-5", now).healthState).toBe("UNAVAILABLE");
  });

  it("enforces org precedence, budget caps, capability matching, and cost/quality modes", () => {
    const candidates = [
      { provider: "openai" as const, modelId: "gpt-4.1", credentialId: "c1" },
      { provider: "anthropic" as const, modelId: "claude-sonnet-4-5", credentialId: "c2" },
      { provider: "gemini" as const, modelId: "gemini-2.5-flash", credentialId: "c3" },
    ];
    const est = estimateContextTokens({ userInput: "Write a parser", expectedOutputTokens: 2000 });

    const costPolicy = resolveEffectiveRoutingPolicy({
      orgPolicy: { blockedProviders: ["gemini"], defaultMode: "COST_OPTIMIZED" },
      userPref: { preferredProvider: "gemini", preferredModel: "gemini-2.5-flash", defaultMode: "COST_OPTIMIZED" },
    });
    const costDecision = selectOptimalModel({
      availableCandidates: candidates,
      capabilities: DEFAULT_NORMALIZED_CAPABILITIES,
      taskCategory: "CODING",
      requirements: { toolCalling: true },
      contextEstimate: est,
      policy: costPolicy,
    });
    // Gemini was blocked by org policy even though user preferred it -> GPT-4.1 wins over Sonnet 4.5 on cost
    expect(costDecision.selected.candidate.provider).toBe("openai");
    expect(costDecision.rejectedCandidates.some((r) => r.provider === "gemini")).toBe(true);

    const qualityPolicy = resolveEffectiveRoutingPolicy({
      orgPolicy: { defaultMode: "QUALITY_FIRST" },
    });
    const qualityDecision = selectOptimalModel({
      availableCandidates: candidates,
      capabilities: DEFAULT_NORMALIZED_CAPABILITIES,
      taskCategory: "CODING",
      requirements: { reasoning: true },
      contextEstimate: est,
      policy: qualityPolicy,
    });
    // Only claude-sonnet-4-5 & gemini-2.5-flash support reasoning; Sonnet 4.5 wins QUALITY_FIRST
    expect(qualityDecision.selected.candidate.modelId).toBe("claude-sonnet-4-5");
  });
});
