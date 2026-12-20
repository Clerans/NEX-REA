import type { AppLogger } from "@nexvision/observability";
import type { ProviderSlug } from "@nexvision/providers";
import {
  classifyTask,
  DEFAULT_NORMALIZED_CAPABILITIES,
  estimateContextTokens,
  ProviderHealthTracker,
  resolveEffectiveRoutingPolicy,
  selectOptimalModel,
  type CircuitBreakerStore,
  type IntelligentRoutingDecision,
  type ModelRegistry,
  type NormalizedModelCapability,
  type OrgRoutingPolicyInput,
  type RequestOutcomeKind,
  type RoutingCandidate,
  type RoutingMode,
  type TaskClassificationInput,
  type UserRoutingPreferenceInput,
} from "@nexvision/routing";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { BillingService } from "../billing/billingService.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";

const serializeBigInts = <T>(val: T): T =>
  JSON.parse(
    JSON.stringify(val, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  ) as T;

export class RoutingIntelligenceService {
  public readonly healthTracker = new ProviderHealthTracker();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly registry: ModelRegistry,
    private readonly circuitBreaker: CircuitBreakerStore,
    private readonly billingService: BillingService,
    private readonly usageQuotaService: UsageQuotaService,
    private readonly logger: AppLogger,
  ) {}

  async listNormalizedCapabilities(): Promise<NormalizedModelCapability[]> {
    const dbProfiles = await this.prisma.modelCapabilityProfile.findMany({
      orderBy: [{ provider: "asc" }, { modelId: "asc" }],
    });
    const byKey = new Map<string, NormalizedModelCapability>();
    for (const def of DEFAULT_NORMALIZED_CAPABILITIES) {
      byKey.set(`${def.provider}:${def.modelId}`, def);
    }
    for (const row of dbProfiles) {
      byKey.set(`${row.provider}:${row.modelId}`, {
        provider: row.provider as ProviderSlug,
        modelId: row.modelId,
        displayName: row.displayName,
        availabilityStatus: row.availabilityStatus,
        privacyClass: row.privacyClass as "local" | "direct_cloud" | "aggregator",
        inputContextLimit: row.inputContextLimit,
        maxOutputTokens: row.maxOutputTokens,
        inputModalities: row.inputModalitiesJson as NormalizedModelCapability["inputModalities"],
        outputModalities: row.outputModalitiesJson as NormalizedModelCapability["outputModalities"],
        toolCalling: row.toolCalling,
        structuredOutput: row.structuredOutput,
        streaming: row.streaming,
        jsonMode: row.jsonMode,
        vision: row.vision,
        imageInput: row.imageInput,
        audioInput: row.audioInput,
        audioOutput: row.audioOutput,
        videoInput: row.videoInput,
        reasoning: row.reasoning,
        codingSuitability: row.codingSuitability,
        longContextSuitability: row.longContextSuitability,
        embedding: row.embedding,
        qualityTier: row.qualityTier,
        metadataVersion: row.metadataVersion,
        lastVerifiedAt: row.lastVerifiedAt.toISOString(),
      });
    }
    return Array.from(byKey.values());
  }

  async getProvidersHealth() {
    const providers: ProviderSlug[] = ["openai", "anthropic", "gemini", "openrouter", "ollama"];
    const snapshots = await this.prisma.providerHealthSnapshot.findMany();
    const statuses = await Promise.all(
      providers.map(async (p) => {
        const cb = await this.circuitBreaker.getProviderStatus(p);
        const modelSnaps = snapshots.filter((s) => s.provider === p);
        const derivedState =
          cb.state === "OPEN"
            ? "UNAVAILABLE"
            : modelSnaps.some((s) => s.healthState === "DEGRADED")
              ? "DEGRADED"
              : modelSnaps.length > 0
                ? "HEALTHY"
                : "UNKNOWN";
        return {
          provider: p,
          circuitState: cb.state,
          recentFailures: cb.failures,
          openedUntilMs: cb.openedUntilMs,
          healthState: derivedState,
          models: modelSnaps,
        };
      }),
    );
    return statuses;
  }

  async recordOutcome(params: {
    readonly provider: ProviderSlug;
    readonly modelId: string;
    readonly outcome: RequestOutcomeKind;
    readonly latencyMs: number;
    readonly ttftMs?: number;
  }) {
    this.healthTracker.recordSample(params.provider, params.modelId, {
      outcome: params.outcome,
      latencyMs: params.latencyMs,
      ...(params.ttftMs !== undefined ? { ttftMs: params.ttftMs } : {}),
      timestampMs: Date.now(),
    });
    const summary = this.healthTracker.getSummary(params.provider, params.modelId);
    await this.prisma.providerHealthSnapshot.upsert({
      where: { provider_modelId: { provider: params.provider, modelId: params.modelId } },
      create: {
        provider: params.provider,
        modelId: params.modelId,
        healthState: summary.healthState,
        sampleCount: summary.sampleCount,
        errorRate: summary.errorRate,
        timeoutRate: summary.timeoutRate,
        rateLimitCount: summary.rateLimitCount,
        authFailureCount: summary.authFailureCount,
        avgLatencyMs: summary.avgLatencyMs,
        avgTtftMs: summary.avgTtftMs,
      },
      update: {
        healthState: summary.healthState,
        sampleCount: summary.sampleCount,
        errorRate: summary.errorRate,
        timeoutRate: summary.timeoutRate,
        rateLimitCount: summary.rateLimitCount,
        authFailureCount: summary.authFailureCount,
        avgLatencyMs: summary.avgLatencyMs,
        avgTtftMs: summary.avgTtftMs,
      },
    });
  }

  async getOrganizationRoutingPolicy(organizationId: string) {
    const row = await this.prisma.organizationRoutingPolicy.findUnique({
      where: { organizationId },
    });
    return serializeBigInts(row);
  }

  async updateOrganizationRoutingPolicy(
    organizationId: string,
    actorUserId: string,
    input: {
      readonly defaultMode?: RoutingMode | undefined;
      readonly allowedProviders?: readonly string[] | undefined;
      readonly blockedProviders?: readonly string[] | undefined;
      readonly allowedModels?: readonly string[] | undefined;
      readonly blockedModels?: readonly string[] | undefined;
      readonly preferredProvider?: string | null | undefined;
      readonly preferredModel?: string | null | undefined;
      readonly allowUserOverride?: boolean | undefined;
      readonly allowFallback?: boolean | undefined;
      readonly allowCloudFallback?: boolean | undefined;
      readonly allowAggregatorFallback?: boolean | undefined;
      readonly requireKnownCost?: boolean | undefined;
      readonly maxEstimatedCostMinor?: string | null | undefined;
      readonly maxContextTokens?: number | null | undefined;
      readonly dataResidency?: string | null | undefined;
    },
  ) {
    const costMinor =
      input.maxEstimatedCostMinor === undefined
        ? undefined
        : input.maxEstimatedCostMinor === null
          ? null
          : BigInt(input.maxEstimatedCostMinor);

    const saved = await this.prisma.organizationRoutingPolicy.upsert({
      where: { organizationId },
      create: {
        organizationId,
        defaultMode: input.defaultMode ?? "BALANCED",
        allowedProvidersJson: (input.allowedProviders ?? []) as unknown as Prisma.InputJsonValue,
        blockedProvidersJson: (input.blockedProviders ?? []) as unknown as Prisma.InputJsonValue,
        allowedModelsJson: (input.allowedModels ?? []) as unknown as Prisma.InputJsonValue,
        blockedModelsJson: (input.blockedModels ?? []) as unknown as Prisma.InputJsonValue,
        preferredProvider: input.preferredProvider ?? null,
        preferredModel: input.preferredModel ?? null,
        allowUserOverride: input.allowUserOverride ?? true,
        allowFallback: input.allowFallback ?? true,
        allowCloudFallback: input.allowCloudFallback ?? false,
        allowAggregatorFallback: input.allowAggregatorFallback ?? false,
        requireKnownCost: input.requireKnownCost ?? false,
        maxEstimatedCostMinor: costMinor ?? null,
        maxContextTokens: input.maxContextTokens ?? null,
        dataResidency: input.dataResidency ?? null,
        updatedById: actorUserId,
      },
      update: {
        ...(input.defaultMode !== undefined ? { defaultMode: input.defaultMode } : {}),
        ...(input.allowedProviders !== undefined
          ? { allowedProvidersJson: input.allowedProviders as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.blockedProviders !== undefined
          ? { blockedProvidersJson: input.blockedProviders as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.allowedModels !== undefined
          ? { allowedModelsJson: input.allowedModels as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.blockedModels !== undefined
          ? { blockedModelsJson: input.blockedModels as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.preferredProvider !== undefined ? { preferredProvider: input.preferredProvider } : {}),
        ...(input.preferredModel !== undefined ? { preferredModel: input.preferredModel } : {}),
        ...(input.allowUserOverride !== undefined ? { allowUserOverride: input.allowUserOverride } : {}),
        ...(input.allowFallback !== undefined ? { allowFallback: input.allowFallback } : {}),
        ...(input.allowCloudFallback !== undefined
          ? { allowCloudFallback: input.allowCloudFallback }
          : {}),
        ...(input.allowAggregatorFallback !== undefined
          ? { allowAggregatorFallback: input.allowAggregatorFallback }
          : {}),
        ...(input.requireKnownCost !== undefined ? { requireKnownCost: input.requireKnownCost } : {}),
        ...(costMinor !== undefined ? { maxEstimatedCostMinor: costMinor } : {}),
        ...(input.maxContextTokens !== undefined ? { maxContextTokens: input.maxContextTokens } : {}),
        ...(input.dataResidency !== undefined ? { dataResidency: input.dataResidency } : {}),
        updatedById: actorUserId,
      },
    });
    return serializeBigInts(saved);
  }

  async getUserRoutingPreference(userId: string) {
    return this.prisma.userRoutingPreference.findUnique({ where: { userId } });
  }

  async updateUserRoutingPreference(
    userId: string,
    input: {
      readonly preferredProvider?: string | null | undefined;
      readonly preferredModel?: string | null | undefined;
      readonly defaultMode?: RoutingMode | undefined;
      readonly pinModel?: boolean | undefined;
      readonly responseStyle?: string | null | undefined;
    },
  ) {
    return this.prisma.userRoutingPreference.upsert({
      where: { userId },
      create: {
        userId,
        preferredProvider: input.preferredProvider ?? null,
        preferredModel: input.preferredModel ?? null,
        defaultMode: input.defaultMode ?? "BALANCED",
        pinModel: input.pinModel ?? false,
        responseStyle: input.responseStyle ?? null,
      },
      update: {
        ...(input.preferredProvider !== undefined ? { preferredProvider: input.preferredProvider } : {}),
        ...(input.preferredModel !== undefined ? { preferredModel: input.preferredModel } : {}),
        ...(input.defaultMode !== undefined ? { defaultMode: input.defaultMode } : {}),
        ...(input.pinModel !== undefined ? { pinModel: input.pinModel } : {}),
        ...(input.responseStyle !== undefined ? { responseStyle: input.responseStyle } : {}),
      },
    });
  }

  async evaluateAndLogDecision(params: {
    readonly organizationId: string | null;
    readonly workspaceId: string;
    readonly userId: string;
    readonly requestId: string;
    readonly availableCandidates: readonly RoutingCandidate[];
    readonly taskInput: TaskClassificationInput;
    readonly contextInput: {
      readonly systemPrompt?: string;
      readonly historyTexts?: readonly string[];
      readonly userInput?: string;
      readonly toolDefinitionsJson?: string;
      readonly retrievedExcerpts?: readonly string[];
      readonly expectedOutputTokens?: number;
    };
    readonly requestMode?: RoutingMode;
    readonly requestPinned?: { readonly provider: ProviderSlug; readonly modelId: string };
  }): Promise<IntelligentRoutingDecision> {
    const [orgRow, userRow, capabilities] = await Promise.all([
      params.organizationId
        ? this.prisma.organizationRoutingPolicy.findUnique({
            where: { organizationId: params.organizationId },
          })
        : Promise.resolve(null),
      this.prisma.userRoutingPreference.findUnique({
        where: { userId: params.userId },
      }),
      this.listNormalizedCapabilities(),
    ]);

    const orgPolicy: OrgRoutingPolicyInput | null = orgRow
      ? {
          policyVersion: orgRow.policyVersion,
          defaultMode: orgRow.defaultMode,
          ...(orgRow.allowedProvidersJson
            ? { allowedProviders: orgRow.allowedProvidersJson as ProviderSlug[] }
            : {}),
          ...(orgRow.blockedProvidersJson
            ? { blockedProviders: orgRow.blockedProvidersJson as ProviderSlug[] }
            : {}),
          ...(orgRow.allowedModelsJson
            ? { allowedModels: orgRow.allowedModelsJson as string[] }
            : {}),
          ...(orgRow.blockedModelsJson
            ? { blockedModels: orgRow.blockedModelsJson as string[] }
            : {}),
          allowUserOverride: orgRow.allowUserOverride,
          allowFallback: orgRow.allowFallback,
          allowCloudFallback: orgRow.allowCloudFallback,
          allowAggregatorFallback: orgRow.allowAggregatorFallback,
          requireKnownCost: orgRow.requireKnownCost,
          maxEstimatedCostMinor: orgRow.maxEstimatedCostMinor,
          maxContextTokens: orgRow.maxContextTokens,
        }
      : null;

    const userPref: UserRoutingPreferenceInput | null = userRow
      ? {
          preferredProvider: (userRow.preferredProvider as ProviderSlug | null) ?? null,
          preferredModel: userRow.preferredModel,
          defaultMode: userRow.defaultMode,
          pinModel: userRow.pinModel,
        }
      : null;

    const effectivePolicy = resolveEffectiveRoutingPolicy({
      orgPolicy,
      userPref,
      ...(params.requestMode ? { requestMode: params.requestMode } : {}),
      ...(params.requestPinned ? { requestPinned: params.requestPinned } : {}),
    });

    const contextEstimate = estimateContextTokens(params.contextInput);
    const task = classifyTask({
      ...params.taskInput,
      estimatedInputTokens: contextEstimate.totalInputTokens,
    });

    const decision = selectOptimalModel({
      availableCandidates: params.availableCandidates,
      capabilities,
      healthTracker: this.healthTracker,
      taskCategory: task.category,
      requirements: task.inferredRequirements,
      contextEstimate,
      policy: effectivePolicy,
    });

    await this.prisma.routingDecision.create({
      data: {
        id: decision.decisionId,
        organizationId: params.organizationId,
        workspaceId: params.workspaceId,
        userId: params.userId,
        requestId: params.requestId,
        taskCategory: decision.taskCategory,
        routingMode: effectivePolicy.mode,
        selectedProvider: decision.selected.candidate.provider,
        selectedModel: decision.selected.candidate.modelId,
        estimatedInputTokens: decision.estimatedInputTokens,
        estimatedOutputTokens: decision.estimatedOutputTokens,
        estimatedCostPicoUsd: decision.selected.estimatedCostPicoUsd,
        estimatedCostMinor: decision.selected.estimatedCostMinor,
        pricingVersion: decision.selected.pricingVersion,
        policyVersion: decision.policyVersion,
        providerHealthState: decision.selected.healthState,
        fallbackCount: 0,
        fallbackTriggered: false,
        rejectedCandidatesJson: decision.rejectedCandidates as unknown as Prisma.InputJsonValue,
        selectionReason: decision.selectionReason.slice(0, 500),
      },
    });

    this.logger.info(
      {
        event: "routing.decision",
        decisionId: decision.decisionId,
        taskCategory: decision.taskCategory,
        selectedProvider: decision.selected.candidate.provider,
        selectedModel: decision.selected.candidate.modelId,
        mode: effectivePolicy.mode,
      },
      "Routing decision evaluated",
    );

    return decision;
  }

  async getOrganizationRoutingAnalytics(
    organizationId: string,
    opts?: { readonly from?: Date; readonly to?: Date },
  ) {
    const where: Prisma.RoutingDecisionWhereInput = {
      organizationId,
      ...(opts?.from || opts?.to
        ? {
            createdAt: {
              ...(opts.from ? { gte: opts.from } : {}),
              ...(opts.to ? { lte: opts.to } : {}),
            },
          }
        : {}),
    };

    const [decisions, byModel, usageCost] = await Promise.all([
      this.prisma.routingDecision.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      this.prisma.routingDecision.groupBy({
        by: ["selectedProvider", "selectedModel", "routingMode"],
        where,
        _count: { id: true },
        _avg: { latencyMs: true, ttftMs: true },
        _sum: { estimatedCostPicoUsd: true, fallbackCount: true },
      }),
      this.prisma.usageEvent.groupBy({
        by: ["provider", "model"],
        where: {
          organizationId,
          resourceType: "AI_TOKENS",
          isBillable: true,
        },
        _sum: {
          estimatedCostPicoUsd: true,
          actualCostPicoUsd: true,
          quantity: true,
        },
        _count: { id: true },
      }),
    ]);

    const totalDecisions = decisions.length;
    const fallbackTriggeredCount = decisions.filter((d) => d.fallbackTriggered).length;

    return serializeBigInts({
      organizationId,
      totalDecisions,
      fallbackRate: totalDecisions > 0 ? fallbackTriggeredCount / totalDecisions : 0,
      distributionByModel: byModel,
      verifiedUsageCosts: usageCost,
      recentDecisions: decisions.slice(0, 25),
    });
  }
}
