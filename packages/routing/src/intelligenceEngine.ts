import { randomUUID } from "node:crypto";
import type { ProviderSlug } from "@nexvision/providers";
import { appError } from "@nexvision/shared";
import {
  computeTokenCostBigInt,
  resolvePricingRecord,
  type UsagePricingRecord,
} from "@nexvision/usage";
import {
  evaluateModelCapabilities,
  type NormalizedCapabilityRequirements,
  type NormalizedModelCapability,
} from "./capabilities.js";
import type { TaskCategory } from "./classifier.js";
import { checkContextWindow, type ContextEstimateResult } from "./contextEstimator.js";
import type { ProviderHealthState, ProviderHealthTracker } from "./health.js";
import type { RoutingCandidate } from "./router.js";

export type RoutingMode =
  | "COST_OPTIMIZED"
  | "BALANCED"
  | "QUALITY_FIRST"
  | "LOW_LATENCY"
  | "USER_SELECTED";

export interface OrgRoutingPolicyInput {
  readonly policyVersion?: string;
  readonly allowedProviders?: readonly ProviderSlug[];
  readonly blockedProviders?: readonly ProviderSlug[];
  readonly allowedModels?: readonly string[];
  readonly blockedModels?: readonly string[];
  readonly defaultMode?: RoutingMode;
  readonly allowUserOverride?: boolean;
  readonly allowFallback?: boolean;
  readonly allowCloudFallback?: boolean;
  readonly allowAggregatorFallback?: boolean;
  readonly requireKnownCost?: boolean;
  readonly maxEstimatedCostMinor?: bigint | null;
  readonly maxContextTokens?: number | null;
  readonly dataResidency?: string | null;
}

export interface UserRoutingPreferenceInput {
  readonly preferredProvider?: ProviderSlug | null;
  readonly preferredModel?: string | null;
  readonly defaultMode?: RoutingMode;
  readonly pinModel?: boolean;
}

export interface EffectiveRoutingPolicy {
  readonly policyVersion: string;
  readonly mode: RoutingMode;
  readonly allowedProviders: readonly ProviderSlug[];
  readonly blockedProviders: readonly ProviderSlug[];
  readonly allowedModels: readonly string[];
  readonly blockedModels: readonly string[];
  readonly allowFallback: boolean;
  readonly allowCloudFallback: boolean;
  readonly allowAggregatorFallback: boolean;
  readonly requireKnownCost: boolean;
  readonly maxEstimatedCostMinor: bigint | null;
  readonly maxContextTokens: number | null;
  readonly pinnedCandidate?: { readonly provider: ProviderSlug; readonly modelId: string };
  readonly preferredCandidate?: { readonly provider: ProviderSlug; readonly modelId: string };
}

export interface RejectedCandidateReason {
  readonly provider: ProviderSlug;
  readonly modelId: string;
  readonly reason: string;
}

export interface ScoredRoutingCandidate {
  readonly candidate: RoutingCandidate;
  readonly capability: NormalizedModelCapability;
  readonly estimatedCostPicoUsd: bigint;
  readonly estimatedCostMinor: bigint;
  readonly costKnown: boolean;
  readonly pricingVersion: string | null;
  readonly healthState: ProviderHealthState;
  readonly avgLatencyMs: number | null;
  readonly score: number;
}

export interface IntelligentRoutingDecision {
  readonly decisionId: string;
  readonly taskCategory: TaskCategory;
  readonly selected: ScoredRoutingCandidate;
  readonly fallbackCandidates: readonly ScoredRoutingCandidate[];
  readonly rejectedCandidates: readonly RejectedCandidateReason[];
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
  readonly policyVersion: string;
  readonly selectionReason: string;
}

/**
 * Resolves effective routing policy with strict precedence:
 * Platform Entitlements > Organization Policy > User Preference > Request Overrides.
 */
export const resolveEffectiveRoutingPolicy = (params: {
  readonly platformAllowedProviders?: readonly ProviderSlug[];
  readonly orgPolicy?: OrgRoutingPolicyInput | null;
  readonly userPref?: UserRoutingPreferenceInput | null;
  readonly requestMode?: RoutingMode;
  readonly requestPinned?: { readonly provider: ProviderSlug; readonly modelId: string };
}): EffectiveRoutingPolicy => {
  const org = params.orgPolicy ?? {};
  const user = params.userPref ?? {};

  const blockedProviders = [...(org.blockedProviders ?? [])];
  let allowedProviders = [...(org.allowedProviders ?? [])];

  if (params.platformAllowedProviders && params.platformAllowedProviders.length > 0) {
    allowedProviders =
      allowedProviders.length > 0
        ? allowedProviders.filter((p) => params.platformAllowedProviders!.includes(p))
        : [...params.platformAllowedProviders];
  }

  const allowUserOverride = org.allowUserOverride !== false;
  let mode: RoutingMode = org.defaultMode ?? "BALANCED";
  if (allowUserOverride && user.defaultMode) {
    mode = user.defaultMode;
  }
  if (allowUserOverride && params.requestMode) {
    mode = params.requestMode;
  }

  let pinnedCandidate: { readonly provider: ProviderSlug; readonly modelId: string } | undefined;
  if (params.requestPinned) {
    pinnedCandidate = params.requestPinned;
    mode = "USER_SELECTED";
  } else if (allowUserOverride && user.pinModel && user.preferredProvider && user.preferredModel) {
    pinnedCandidate = { provider: user.preferredProvider, modelId: user.preferredModel };
    mode = "USER_SELECTED";
  }

  const preferredCandidate =
    user.preferredProvider && user.preferredModel
      ? { provider: user.preferredProvider, modelId: user.preferredModel }
      : undefined;

  return {
    policyVersion: org.policyVersion ?? "2026-12-v1",
    mode,
    allowedProviders,
    blockedProviders,
    allowedModels: [...(org.allowedModels ?? [])],
    blockedModels: [...(org.blockedModels ?? [])],
    allowFallback: org.allowFallback !== false,
    allowCloudFallback: org.allowCloudFallback === true,
    allowAggregatorFallback: org.allowAggregatorFallback === true,
    requireKnownCost: org.requireKnownCost === true,
    maxEstimatedCostMinor: org.maxEstimatedCostMinor ?? null,
    maxContextTokens: org.maxContextTokens ?? null,
    ...(pinnedCandidate ? { pinnedCandidate } : {}),
    ...(preferredCandidate ? { preferredCandidate } : {}),
  };
};

export const selectOptimalModel = (params: {
  readonly availableCandidates: readonly RoutingCandidate[];
  readonly capabilities: readonly NormalizedModelCapability[];
  readonly pricingCatalog?: readonly UsagePricingRecord[];
  readonly healthTracker?: ProviderHealthTracker;
  readonly taskCategory: TaskCategory;
  readonly requirements: NormalizedCapabilityRequirements;
  readonly contextEstimate: ContextEstimateResult;
  readonly policy: EffectiveRoutingPolicy;
  readonly remainingQuotaMinor?: bigint | null;
}): IntelligentRoutingDecision => {
  const rejected: RejectedCandidateReason[] = [];
  const eligible: ScoredRoutingCandidate[] = [];

  for (const cand of params.availableCandidates) {
    if (params.policy.blockedProviders.includes(cand.provider)) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Provider '${cand.provider}' is blocked by organization policy.`,
      });
      continue;
    }

    if (
      params.policy.allowedProviders.length > 0 &&
      !params.policy.allowedProviders.includes(cand.provider)
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Provider '${cand.provider}' is not in organization allowedProviders.`,
      });
      continue;
    }

    const qualified = `${cand.provider}:${cand.modelId}`;
    if (
      params.policy.blockedModels.includes(cand.modelId) ||
      params.policy.blockedModels.includes(qualified)
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Model '${cand.modelId}' is blocked by organization policy.`,
      });
      continue;
    }

    if (
      params.policy.allowedModels.length > 0 &&
      !params.policy.allowedModels.includes(cand.modelId) &&
      !params.policy.allowedModels.includes(qualified)
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Model '${cand.modelId}' is not in organization allowedModels.`,
      });
      continue;
    }

    if (
      params.policy.pinnedCandidate &&
      (cand.provider !== params.policy.pinnedCandidate.provider ||
        cand.modelId !== params.policy.pinnedCandidate.modelId)
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: "Skipped because request/user explicitly pinned another model.",
      });
      continue;
    }

    const cap = params.capabilities.find(
      (c) => c.provider === cand.provider && c.modelId === cand.modelId,
    );
    if (!cap) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: "No verified capability profile registered for model.",
      });
      continue;
    }

    if (cap.availabilityStatus === "UNAVAILABLE" || cap.availabilityStatus === "DISABLED") {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Model availability status is '${cap.availabilityStatus}'.`,
      });
      continue;
    }

    const health = params.healthTracker?.getSummary(cand.provider, cand.modelId);
    const healthState: ProviderHealthState = health?.healthState ?? "UNKNOWN";
    if (healthState === "UNAVAILABLE") {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: "Provider/model health is UNAVAILABLE based on recent request telemetry.",
      });
      continue;
    }

    const capCheck = evaluateModelCapabilities(cap, params.requirements);
    if (!capCheck.matched) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: capCheck.failedReasons.join(" "),
      });
      continue;
    }

    if (
      params.policy.maxContextTokens !== null &&
      params.contextEstimate.totalInputTokens > params.policy.maxContextTokens
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Estimated input tokens (${params.contextEstimate.totalInputTokens}) exceed policy maxContextTokens (${params.policy.maxContextTokens}).`,
      });
      continue;
    }

    const ctxCheck = checkContextWindow({
      estimate: params.contextEstimate,
      inputContextLimit: cap.inputContextLimit,
      maxOutputTokens: cap.maxOutputTokens,
    });
    if (!ctxCheck.fits) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: ctxCheck.reason ?? "Context window overflow.",
      });
      continue;
    }

    const pricing = resolvePricingRecord(cand.provider, cand.modelId, params.pricingCatalog);
    const costCalc = computeTokenCostBigInt({
      inputTokens: params.contextEstimate.totalInputTokens,
      outputTokens: params.contextEstimate.expectedOutputTokens,
      pricing,
    });

    if (
      !costCalc.costKnown &&
      (params.policy.requireKnownCost || params.policy.maxEstimatedCostMinor !== null)
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: "Model pricing is unknown under strict budget policy.",
      });
      continue;
    }

    if (
      params.policy.maxEstimatedCostMinor !== null &&
      costCalc.estimatedCostMinor > params.policy.maxEstimatedCostMinor
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: `Estimated cost (${costCalc.estimatedCostMinor} cents) exceeds policy cap (${params.policy.maxEstimatedCostMinor} cents).`,
      });
      continue;
    }

    if (
      params.remainingQuotaMinor !== undefined &&
      params.remainingQuotaMinor !== null &&
      costCalc.estimatedCostMinor > params.remainingQuotaMinor
    ) {
      rejected.push({
        provider: cand.provider,
        modelId: cand.modelId,
        reason: "Estimated cost exceeds remaining organization quota.",
      });
      continue;
    }

    // Deterministic scoring within constraints
    const costPenalty = Number(costCalc.estimatedCostPicoUsd / 1_000_000n) / 1000;
    const latencyPenalty = (health?.avgLatencyMs ?? 400) / 100;
    const qualityBonus = cap.qualityTier * 20;
    const codingBonus =
      params.taskCategory === "CODING" || params.taskCategory === "DEBUGGING"
        ? (cap.codingSuitability ?? 50) * 0.5
        : 0;
    const degradedPenalty =
      cap.availabilityStatus === "DEGRADED" || healthState === "DEGRADED" ? 25 : 0;
    const userPrefBonus =
      params.policy.preferredCandidate &&
      params.policy.preferredCandidate.provider === cand.provider &&
      params.policy.preferredCandidate.modelId === cand.modelId
        ? 10
        : 0;

    let score = 0;
    switch (params.policy.mode) {
      case "COST_OPTIMIZED":
        score = 1000 - costPenalty * 10 + qualityBonus * 0.3 - degradedPenalty + userPrefBonus;
        break;
      case "QUALITY_FIRST":
        score = qualityBonus * 3 + codingBonus - degradedPenalty - costPenalty * 0.05 + userPrefBonus;
        break;
      case "LOW_LATENCY":
        score = 1000 - latencyPenalty * 10 + qualityBonus * 0.2 - degradedPenalty + userPrefBonus;
        break;
      case "USER_SELECTED":
        score = 1000 + userPrefBonus - degradedPenalty;
        break;
      case "BALANCED":
      default:
        score = 500 + qualityBonus + codingBonus - costPenalty * 2 - latencyPenalty - degradedPenalty + userPrefBonus;
        break;
    }

    eligible.push({
      candidate: cand,
      capability: cap,
      estimatedCostPicoUsd: costCalc.estimatedCostPicoUsd,
      estimatedCostMinor: costCalc.estimatedCostMinor,
      costKnown: costCalc.costKnown,
      pricingVersion: costCalc.pricingVersion,
      healthState,
      avgLatencyMs: health?.avgLatencyMs ?? null,
      score,
    });
  }

  if (eligible.length === 0) {
    const summary = rejected
      .slice(0, 3)
      .map((r) => `${r.provider}:${r.modelId} (${r.reason})`)
      .join("; ");
    throw appError(
      "PROVIDER_ERROR",
      `No eligible model satisfied policy and capability constraints. ${summary}`,
      422,
    );
  }

  eligible.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return `${a.candidate.provider}:${a.candidate.modelId}`.localeCompare(
      `${b.candidate.provider}:${b.candidate.modelId}`,
    );
  });

  const selected = eligible[0]!;
  const fallbackCandidates = params.policy.allowFallback
    ? eligible.slice(1).filter((fb) => {
        if (selected.capability.privacyClass === "local" && fb.capability.privacyClass !== "local") {
          return params.policy.allowCloudFallback;
        }
        if (
          selected.capability.privacyClass === "direct_cloud" &&
          fb.capability.privacyClass === "aggregator"
        ) {
          return params.policy.allowAggregatorFallback;
        }
        return true;
      })
    : [];

  return {
    decisionId: randomUUID(),
    taskCategory: params.taskCategory,
    selected,
    fallbackCandidates,
    rejectedCandidates: rejected,
    estimatedInputTokens: params.contextEstimate.totalInputTokens,
    estimatedOutputTokens: params.contextEstimate.expectedOutputTokens,
    policyVersion: params.policy.policyVersion,
    selectionReason: `Selected ${selected.candidate.provider}:${selected.candidate.modelId} under mode=${params.policy.mode} for task=${params.taskCategory} (score=${selected.score.toFixed(2)}).`,
  };
};
