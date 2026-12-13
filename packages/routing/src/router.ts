import { appError, type AppError } from "@nexvision/shared";
import type {
  AIProviderAdapter,
  ProviderChatRequest,
  ProviderDispatchCredentials,
  ProviderSlug,
  ProviderStreamEvent,
} from "@nexvision/providers";
import { ModelRegistry, providerPrivacyClass, type CatalogModelEntry, type PrivacyClass } from "./catalog.js";
import type { CircuitBreakerStore } from "./circuitBreaker.js";

export interface OrganizationModelPolicy {
  readonly allowedProviders?: readonly ProviderSlug[];
  readonly blockedProviders?: readonly ProviderSlug[];
  readonly allowedModels?: readonly string[];
  readonly blockedModels?: readonly string[];
  readonly allowCloudFallback?: boolean;
  readonly allowAggregatorFallback?: boolean;
}

export interface CapabilityRequirements {
  readonly tools?: boolean;
  readonly vision?: boolean;
  readonly reasoning?: boolean;
  readonly jsonMode?: boolean;
  readonly minContextTokens?: number;
}

export type RoutingStrategy = "balanced" | "cost" | "latency";

export interface RoutingCandidate {
  readonly provider: ProviderSlug;
  readonly modelId: string;
  readonly credentialId: string;
}

export interface RoutingRequest {
  readonly mode: "manual" | "auto";
  readonly primary?: RoutingCandidate;
  readonly fallbackCandidates?: readonly RoutingCandidate[];
  readonly availableCredentials: readonly RoutingCandidate[];
  readonly requirements?: CapabilityRequirements;
  readonly strategy?: RoutingStrategy;
  readonly organizationPolicy?: OrganizationModelPolicy;
  readonly maxRetriesPerCandidate?: number;
  readonly baseRetryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
}

export interface LatencyTracker {
  recordLatency(provider: ProviderSlug, modelId: string, latencyMs: number): void;
  getLatencyMs(provider: ProviderSlug, modelId: string): number | undefined;
}

export class InMemoryLatencyTracker implements LatencyTracker {
  private readonly ewma = new Map<string, number>();

  public recordLatency(provider: ProviderSlug, modelId: string, latencyMs: number): void {
    const key = `${provider}:${modelId}`;
    const prev = this.ewma.get(key);
    this.ewma.set(key, prev === undefined ? latencyMs : Math.round(prev * 0.7 + latencyMs * 0.3));
  }

  public getLatencyMs(provider: ProviderSlug, modelId: string): number | undefined {
    return this.ewma.get(`${provider}:${modelId}`);
  }
}

export const computeBackoffMs = (
  attempt: number,
  baseDelayMs = 250,
  maxDelayMs = 4000,
  randomFn: () => number = Math.random,
): number => {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
  // Full jitter in [exp * 0.5, exp]
  return Math.round(exp * (0.5 + 0.5 * randomFn()));
};

const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      const err = new Error("Aborted");
      err.name = "AbortError";
      reject(err);
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export const isCandidateAllowedByOrgPolicy = (
  candidate: { readonly provider: ProviderSlug; readonly modelId: string },
  policy?: OrganizationModelPolicy,
): boolean => {
  if (!policy) return true;
  if (policy.blockedProviders?.includes(candidate.provider)) return false;
  if (policy.allowedProviders && policy.allowedProviders.length > 0 && !policy.allowedProviders.includes(candidate.provider)) {
    return false;
  }
  const qualified = `${candidate.provider}:${candidate.modelId}`;
  if (policy.blockedModels?.includes(candidate.modelId) || policy.blockedModels?.includes(qualified)) {
    return false;
  }
  if (
    policy.allowedModels &&
    policy.allowedModels.length > 0 &&
    !policy.allowedModels.includes(candidate.modelId) &&
    !policy.allowedModels.includes(qualified)
  ) {
    return false;
  }
  return true;
};

export const isFallbackAllowedAcrossPrivacyBoundary = (
  primaryPrivacy: PrivacyClass,
  fallbackPrivacy: PrivacyClass,
  policy?: OrganizationModelPolicy,
): boolean => {
  if (primaryPrivacy === "local" && fallbackPrivacy !== "local") {
    return policy?.allowCloudFallback === true;
  }
  if (primaryPrivacy === "direct_cloud" && fallbackPrivacy === "aggregator") {
    return policy?.allowAggregatorFallback === true;
  }
  return true;
};

const matchesCapabilities = (
  entry: CatalogModelEntry,
  req?: CapabilityRequirements,
): boolean => {
  if (!req) return true;
  if (req.tools && !entry.capabilities.tools) return false;
  if (req.vision && !entry.capabilities.vision) return false;
  if (req.reasoning && !entry.capabilities.reasoning) return false;
  if (req.jsonMode && !entry.capabilities.jsonMode) return false;
  if (
    req.minContextTokens !== undefined &&
    entry.capabilities.maxContextTokens !== null &&
    entry.capabilities.maxContextTokens < req.minContextTokens
  ) {
    return false;
  }
  return true;
};

const scoreCandidate = (
  entry: CatalogModelEntry,
  strategy: RoutingStrategy,
  observedLatency?: number,
): number => {
  const latency = observedLatency ?? entry.baselineLatencyMs;
  const cost = entry.pricingMicros
    ? entry.pricingMicros.inputPer1MTokensMicros + entry.pricingMicros.outputPer1MTokensMicros
    : entry.privacyClass === "local"
      ? 0
      : 10_000_000;

  if (strategy === "cost") return cost * 10 + latency;
  if (strategy === "latency") return latency * 1000 + Math.round(cost / 1000);
  // balanced
  return Math.round(cost / 1000) + latency * 10;
};

export class ModelRouter {
  constructor(
    private readonly registry: ModelRegistry,
    private readonly adapters: ReadonlyMap<ProviderSlug, AIProviderAdapter>,
    private readonly circuitBreaker: CircuitBreakerStore,
    private readonly latencyTracker: LatencyTracker = new InMemoryLatencyTracker(),
  ) {}

  public async selectCandidates(req: RoutingRequest): Promise<readonly RoutingCandidate[]> {
    const ordered: RoutingCandidate[] = [];

    if (req.mode === "manual") {
      if (!req.primary) {
        throw appError("VALIDATION_ERROR", "Manual routing requires a primary provider/model selection.", 400);
      }
      if (!isCandidateAllowedByOrgPolicy(req.primary, req.organizationPolicy)) {
        throw appError(
          "FORBIDDEN",
          `Model '${req.primary.provider}:${req.primary.modelId}' is restricted by organization policy.`,
          403,
        );
      }
      ordered.push(req.primary);

      const primaryPrivacy = providerPrivacyClass(req.primary.provider);
      for (const fb of req.fallbackCandidates ?? []) {
        if (!isCandidateAllowedByOrgPolicy(fb, req.organizationPolicy)) continue;
        if (!isFallbackAllowedAcrossPrivacyBoundary(primaryPrivacy, providerPrivacyClass(fb.provider), req.organizationPolicy)) {
          continue;
        }
        if (!ordered.some((o) => o.provider === fb.provider && o.modelId === fb.modelId)) {
          ordered.push(fb);
        }
      }
    } else {
      const strategy = req.strategy ?? "balanced";
      const scored: Array<{ candidate: RoutingCandidate; score: number }> = [];
      for (const c of req.availableCredentials) {
        if (!isCandidateAllowedByOrgPolicy(c, req.organizationPolicy)) continue;
        const adapter = this.adapters.get(c.provider);
        const catalogEntry: CatalogModelEntry = this.registry.get(c.provider, c.modelId) ?? {
          provider: c.provider,
          modelId: c.modelId,
          displayName: c.modelId,
          capabilities: adapter ? adapter.detectCapabilities(c.modelId) : {
            streaming: true,
            tools: false,
            vision: false,
            reasoning: false,
            jsonMode: false,
            maxContextTokens: null,
          },
          privacyClass: providerPrivacyClass(c.provider),
          baselineLatencyMs: 450,
          available: true,
        };
        if (!catalogEntry.available) continue;
        if (!matchesCapabilities(catalogEntry, req.requirements)) continue;
        const observedLatency = this.latencyTracker.getLatencyMs(c.provider, c.modelId);
        scored.push({
          candidate: c,
          score: scoreCandidate(catalogEntry, strategy, observedLatency),
        });
      }
      scored.sort((a, b) => a.score - b.score);
      for (const item of scored) {
        ordered.push(item.candidate);
      }
    }

    // Filter out providers with OPEN circuit breakers and unavailable models
    const healthy: RoutingCandidate[] = [];
    for (const c of ordered) {
      const [providerOk, modelOk] = await Promise.all([
        this.circuitBreaker.canAttemptProvider(c.provider),
        this.circuitBreaker.isModelAvailable(c.provider, c.modelId),
      ]);
      if (providerOk && modelOk) {
        healthy.push(c);
      }
    }

    if (healthy.length === 0) {
      throw appError(
        "PROVIDER_ERROR",
        "No healthy, policy-compliant provider/model candidates are available.",
        503,
        { retryable: true },
      );
    }

    return healthy;
  }

  public async *streamWithRouting(params: {
    readonly routing: RoutingRequest;
    readonly chatRequest: Omit<ProviderChatRequest, "model">;
    readonly resolveCredentials: (candidate: RoutingCandidate) => Promise<ProviderDispatchCredentials>;
    readonly signal?: AbortSignal;
    readonly sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  }): AsyncIterable<{
    readonly candidate: RoutingCandidate;
    readonly event: ProviderStreamEvent;
  }> {
    const candidates = await this.selectCandidates(params.routing);
    const maxRetries = params.routing.maxRetriesPerCandidate ?? 1;
    const baseDelay = params.routing.baseRetryDelayMs ?? 200;
    const maxDelay = params.routing.maxRetryDelayMs ?? 2000;
    const sleep = params.sleepFn ?? sleepWithAbort;

    let lastError: AppError | null = null;

    for (const candidate of candidates) {
      const adapter = this.adapters.get(candidate.provider);
      if (!adapter) continue;

      let credentials: ProviderDispatchCredentials;
      try {
        credentials = await params.resolveCredentials(candidate);
      } catch (err) {
        lastError = appError(
          "PROVIDER_ERROR",
          err instanceof Error ? err.message : "Failed to resolve provider credentials.",
          500,
        );
        continue;
      }

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (params.signal?.aborted) {
          yield {
            candidate,
            event: { type: "response.done", finishReason: "cancelled" },
          };
          return;
        }

        const startedAt = performance.now();
        let streamedAnyToken = false;
        let candidateFailedPreStream = false;
        let preStreamError: AppError | null = null;

        for await (const event of adapter.streamChat(
          { ...params.chatRequest, model: candidate.modelId },
          credentials,
          params.signal,
        )) {
          if (
            event.type === "text.delta" ||
            event.type === "thinking.delta" ||
            event.type === "tool_call.start"
          ) {
            streamedAnyToken = true;
          }

          if (event.type === "error") {
            if (!event.streamedAnyToken && !streamedAnyToken) {
              // Safe to retry or fallback ONLY before any token has streamed!
              candidateFailedPreStream = true;
              preStreamError = event.error;
              break;
            }
            // Partial generation failure after streaming began: NEVER retry or fallback!
            await this.circuitBreaker.recordProviderFailure(candidate.provider);
            yield { candidate, event };
            return;
          }

          if (event.type === "response.done") {
            if (event.finishReason !== "cancelled" && event.finishReason !== "error") {
              await this.circuitBreaker.recordProviderSuccess(candidate.provider);
              this.latencyTracker.recordLatency(
                candidate.provider,
                candidate.modelId,
                Math.round(performance.now() - startedAt),
              );
            }
          }

          yield { candidate, event };
        }

        if (!candidateFailedPreStream) {
          return;
        }

        lastError = preStreamError;
        const upstreamStatus = (preStreamError?.details as { upstreamStatus?: number } | undefined)?.upstreamStatus;
        if (upstreamStatus === 404) {
          // Model-specific unavailability rather than provider-wide outage
          await this.circuitBreaker.markModelUnavailable(candidate.provider, candidate.modelId);
          break;
        }

        if (preStreamError?.statusCode === 401 || preStreamError?.statusCode === 400) {
          // Non-retryable auth/bad-request for this credential; move to next candidate
          await this.circuitBreaker.recordProviderFailure(candidate.provider);
          break;
        }

        await this.circuitBreaker.recordProviderFailure(candidate.provider);

        if (attempt < maxRetries && preStreamError?.retryable) {
          const delayMs = computeBackoffMs(attempt, baseDelay, maxDelay);
          try {
            await sleep(delayMs, params.signal);
          } catch {
            yield { candidate, event: { type: "response.done", finishReason: "cancelled" } };
            return;
          }
        }
      }
    }

    yield {
      candidate: candidates[0]!,
      event: {
        type: "error",
        error:
          lastError ??
          appError("PROVIDER_ERROR", "All provider candidates failed before streaming.", 502, {
            retryable: true,
          }),
        streamedAnyToken: false,
      },
    };
  }
}
