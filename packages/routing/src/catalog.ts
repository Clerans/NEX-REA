import type {
  ModelPricingMicros,
  ProviderCapabilities,
  ProviderModelDescriptor,
  ProviderSlug,
} from "@nexvision/providers";

export type PrivacyClass = "local" | "direct_cloud" | "aggregator";

export interface CatalogModelEntry {
  readonly provider: ProviderSlug;
  readonly modelId: string;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
  readonly pricingMicros?: ModelPricingMicros;
  readonly privacyClass: PrivacyClass;
  readonly baselineLatencyMs: number;
  readonly available: boolean;
}

export const providerPrivacyClass = (provider: ProviderSlug): PrivacyClass => {
  switch (provider) {
    case "ollama":
      return "local";
    case "openrouter":
      return "aggregator";
    case "openai":
    case "anthropic":
    case "gemini":
      return "direct_cloud";
  }
};

/**
 * Curated baseline pricing & latency hints used only when a provider's live
 * model listing omits pricing or when scoring candidates before live discovery.
 * Adapters remain dynamic and merge live models seamlessly.
 */
export const DEFAULT_CATALOG_SEEDS: readonly CatalogModelEntry[] = [
  {
    provider: "openai",
    modelId: "gpt-4.1",
    displayName: "GPT-4.1",
    capabilities: { streaming: true, tools: true, vision: true, reasoning: false, jsonMode: true, maxContextTokens: 1_000_000 },
    pricingMicros: { inputPer1MTokensMicros: 2_000_000, outputPer1MTokensMicros: 8_000_000, cachedInputPer1MTokensMicros: 500_000 },
    privacyClass: "direct_cloud",
    baselineLatencyMs: 420,
    available: true,
  },
  {
    provider: "openai",
    modelId: "gpt-4.1-mini",
    displayName: "GPT-4.1 Mini",
    capabilities: { streaming: true, tools: true, vision: true, reasoning: false, jsonMode: true, maxContextTokens: 1_000_000 },
    pricingMicros: { inputPer1MTokensMicros: 400_000, outputPer1MTokensMicros: 1_600_000, cachedInputPer1MTokensMicros: 100_000 },
    privacyClass: "direct_cloud",
    baselineLatencyMs: 250,
    available: true,
  },
  {
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    displayName: "Claude Sonnet 4.5",
    capabilities: { streaming: true, tools: true, vision: true, reasoning: true, jsonMode: true, maxContextTokens: 200_000 },
    pricingMicros: { inputPer1MTokensMicros: 3_000_000, outputPer1MTokensMicros: 15_000_000, cachedInputPer1MTokensMicros: 300_000 },
    privacyClass: "direct_cloud",
    baselineLatencyMs: 480,
    available: true,
  },
  {
    provider: "anthropic",
    modelId: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    capabilities: { streaming: true, tools: true, vision: true, reasoning: true, jsonMode: true, maxContextTokens: 200_000 },
    pricingMicros: { inputPer1MTokensMicros: 800_000, outputPer1MTokensMicros: 4_000_000, cachedInputPer1MTokensMicros: 80_000 },
    privacyClass: "direct_cloud",
    baselineLatencyMs: 260,
    available: true,
  },
  {
    provider: "gemini",
    modelId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    capabilities: { streaming: true, tools: true, vision: true, reasoning: true, jsonMode: true, maxContextTokens: 1_048_576 },
    pricingMicros: { inputPer1MTokensMicros: 150_000, outputPer1MTokensMicros: 600_000, cachedInputPer1MTokensMicros: 37_500 },
    privacyClass: "direct_cloud",
    baselineLatencyMs: 220,
    available: true,
  },
  {
    provider: "gemini",
    modelId: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    capabilities: { streaming: true, tools: true, vision: true, reasoning: true, jsonMode: true, maxContextTokens: 1_048_576 },
    pricingMicros: { inputPer1MTokensMicros: 1_250_000, outputPer1MTokensMicros: 10_000_000, cachedInputPer1MTokensMicros: 312_500 },
    privacyClass: "direct_cloud",
    baselineLatencyMs: 550,
    available: true,
  },
];

export class ModelRegistry {
  private readonly entries = new Map<string, CatalogModelEntry>();

  constructor(seeds: readonly CatalogModelEntry[] = DEFAULT_CATALOG_SEEDS) {
    for (const item of seeds) {
      this.upsert(item);
    }
  }

  private key(provider: ProviderSlug, modelId: string): string {
    return `${provider}:${modelId}`;
  }

  public upsert(entry: CatalogModelEntry): void {
    this.entries.set(this.key(entry.provider, entry.modelId), entry);
  }

  public mergeDiscovered(models: readonly ProviderModelDescriptor[]): void {
    for (const m of models) {
      const existing = this.entries.get(this.key(m.provider, m.id));
      this.upsert({
        provider: m.provider,
        modelId: m.id,
        displayName: m.displayName,
        capabilities: m.capabilities,
        ...(m.pricingMicros
          ? { pricingMicros: m.pricingMicros }
          : existing?.pricingMicros
            ? { pricingMicros: existing.pricingMicros }
            : {}),
        privacyClass: providerPrivacyClass(m.provider),
        baselineLatencyMs: existing?.baselineLatencyMs ?? (m.provider === "ollama" ? 300 : 450),
        available: existing?.available ?? true,
      });
    }
  }

  public setModelAvailability(provider: ProviderSlug, modelId: string, available: boolean): void {
    const existing = this.entries.get(this.key(provider, modelId));
    if (existing) {
      this.entries.set(this.key(provider, modelId), { ...existing, available });
    }
  }

  public get(provider: ProviderSlug, modelId: string): CatalogModelEntry | undefined {
    return this.entries.get(this.key(provider, modelId));
  }

  public listAll(): readonly CatalogModelEntry[] {
    return Array.from(this.entries.values());
  }
}
