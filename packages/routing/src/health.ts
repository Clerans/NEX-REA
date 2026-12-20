import type { ProviderSlug } from "@nexvision/providers";

export type ProviderHealthState = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export type RequestOutcomeKind =
  | "SUCCESS"
  | "TIMEOUT"
  | "RATE_LIMIT"
  | "AUTH_FAILURE"
  | "SERVER_ERROR";

export interface ProviderSample {
  readonly outcome: RequestOutcomeKind;
  readonly latencyMs: number;
  readonly ttftMs?: number;
  readonly timestampMs: number;
}

export interface ProviderHealthSummary {
  readonly provider: ProviderSlug;
  readonly modelId: string;
  readonly healthState: ProviderHealthState;
  readonly sampleCount: number;
  readonly errorRate: number;
  readonly timeoutRate: number;
  readonly rateLimitCount: number;
  readonly authFailureCount: number;
  readonly avgLatencyMs: number | null;
  readonly avgTtftMs: number | null;
}

export class ProviderHealthTracker {
  private readonly samples = new Map<string, ProviderSample[]>();

  constructor(
    private readonly windowMs: number = 5 * 60_000,
    private readonly maxSamplesPerKey: number = 100,
    private readonly minLatencySamples: number = 3,
  ) {}

  private key(provider: ProviderSlug, modelId: string): string {
    return `${provider}:${modelId}`;
  }

  public recordSample(
    provider: ProviderSlug,
    modelId: string,
    sample: ProviderSample,
  ): void {
    const k = this.key(provider, modelId);
    const cutoff = sample.timestampMs - this.windowMs;
    const existing = (this.samples.get(k) ?? []).filter((s) => s.timestampMs >= cutoff);
    existing.push(sample);
    if (existing.length > this.maxSamplesPerKey) {
      existing.shift();
    }
    this.samples.set(k, existing);
  }

  public getSummary(
    provider: ProviderSlug,
    modelId: string,
    nowMs: number = Date.now(),
  ): ProviderHealthSummary {
    const k = this.key(provider, modelId);
    const cutoff = nowMs - this.windowMs;
    const list = (this.samples.get(k) ?? []).filter((s) => s.timestampMs >= cutoff);

    if (list.length === 0) {
      return {
        provider,
        modelId,
        healthState: "UNKNOWN",
        sampleCount: 0,
        errorRate: 0,
        timeoutRate: 0,
        rateLimitCount: 0,
        authFailureCount: 0,
        avgLatencyMs: null,
        avgTtftMs: null,
      };
    }

    const total = list.length;
    const timeouts = list.filter((s) => s.outcome === "TIMEOUT").length;
    const rateLimits = list.filter((s) => s.outcome === "RATE_LIMIT").length;
    const authFailures = list.filter((s) => s.outcome === "AUTH_FAILURE").length;
    const infraErrors = list.filter(
      (s) => s.outcome === "SERVER_ERROR" || s.outcome === "TIMEOUT" || s.outcome === "RATE_LIMIT",
    ).length;

    const errorRate = infraErrors / total;
    const timeoutRate = timeouts / total;

    const successes = list.filter((s) => s.outcome === "SUCCESS");
    const avgLatencyMs =
      successes.length >= this.minLatencySamples
        ? Math.round(successes.reduce((a, b) => a + b.latencyMs, 0) / successes.length)
        : null;
    const ttfts = successes.map((s) => s.ttftMs).filter((t): t is number => t !== undefined);
    const avgTtftMs =
      ttfts.length >= this.minLatencySamples
        ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length)
        : null;

    let healthState: ProviderHealthState = "HEALTHY";
    // Distinguish credential auth failures from provider outage:
    // only infra errors/timeouts/rate-limits degrade or open provider health.
    if (total >= 3 && errorRate >= 0.7) {
      healthState = "UNAVAILABLE";
    } else if (infraErrors > 0 && errorRate >= 0.25) {
      healthState = "DEGRADED";
    }

    return {
      provider,
      modelId,
      healthState,
      sampleCount: total,
      errorRate,
      timeoutRate,
      rateLimitCount: rateLimits,
      authFailureCount: authFailures,
      avgLatencyMs,
      avgTtftMs,
    };
  }
}
