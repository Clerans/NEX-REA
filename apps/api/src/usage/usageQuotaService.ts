import { randomUUID } from "node:crypto";
import { appError } from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import type { EntitlementKey } from "@nexvision/billing";
import {
  evaluateQuotaPolicy,
  getUtcMonthPeriod,
  reconcileUsageAggregates,
  type CanonicalUsageEventInput,
  type QuotaEvaluationResult,
  type UsageResourceType,
  type UsageUnit,
} from "@nexvision/usage";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { BillingService } from "../billing/billingService.js";

const serializeBigInts = <T>(val: T): T =>
  JSON.parse(
    JSON.stringify(val, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  ) as T;

export class UsageQuotaService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly billingService: BillingService,
    private readonly logger: AppLogger,
  ) {}

  async resolveBillingPeriod(
    organizationId: string,
    now: Date = new Date(),
  ): Promise<{ readonly start: Date; readonly end: Date }> {
    const sub = await this.prisma.subscription.findFirst({
      where: {
        organizationId,
        status: { in: ["ACTIVE", "TRIALING", "PAST_DUE", "CANCEL_AT_PERIOD_END"] },
      },
      orderBy: { updatedAt: "desc" },
    });
    if (sub && sub.currentPeriodStart < sub.currentPeriodEnd) {
      return { start: sub.currentPeriodStart, end: sub.currentPeriodEnd };
    }
    return getUtcMonthPeriod(now);
  }

  private async getResourceLimit(
    organizationId: string,
    resourceType: UsageResourceType,
  ): Promise<{ readonly hardLimit: bigint | null; readonly featureRequired?: EntitlementKey }> {
    const ents = await this.billingService.resolveOrganizationEntitlements(organizationId);
    const byKey = new Map(ents.map((e) => [e.featureKey, e]));

    switch (resourceType) {
      case "DOCUMENT_STORAGE": {
        const storage = byKey.get("storage.max_bytes");
        return {
          hardLimit: storage?.limit !== null && storage?.limit !== undefined ? BigInt(storage.limit) : 50n * 1024n * 1024n,
          featureRequired: "documents.upload",
        };
      }
      case "BROWSER_RESEARCH":
        return { hardLimit: null, featureRequired: "browser.research" };
      case "WORKFLOW_EXECUTION":
        return { hardLimit: null, featureRequired: "workflows.execute" };
      case "AGENT_EXECUTION":
        return { hardLimit: null, featureRequired: "agents.execute" };
      case "TOOL_EXECUTION":
        return { hardLimit: null, featureRequired: "tools.execute" };
      default:
        return { hardLimit: null };
    }
  }

  async checkQuota(params: {
    readonly organizationId: string;
    readonly resourceType: UsageResourceType;
    readonly requestedQuantity: bigint;
    readonly now?: Date;
  }): Promise<QuotaEvaluationResult> {
    const now = params.now ?? new Date();
    const { hardLimit, featureRequired } = await this.getResourceLimit(
      params.organizationId,
      params.resourceType,
    );

    if (featureRequired) {
      const ents = await this.billingService.resolveOrganizationEntitlements(params.organizationId, now);
      const feat = ents.find((e) => e.featureKey === featureRequired);
      if (!feat || !feat.allowed) {
        return {
          allowed: false,
          hardLimit: 0n,
          used: 0n,
          reserved: 0n,
          requested: params.requestedQuantity,
          remaining: 0n,
          utilizationPercent: 100,
          softWarningTriggered: true,
          reason: `Current plan does not permit '${featureRequired}'.`,
        };
      }
    }

    const period = await this.resolveBillingPeriod(params.organizationId, now);
    const [usageAgg, adjustmentAgg, reservedAgg] = await Promise.all([
      this.prisma.usageEvent.aggregate({
        where: {
          organizationId: params.organizationId,
          resourceType: params.resourceType,
          isBillable: true,
          ...(params.resourceType !== "DOCUMENT_STORAGE"
            ? { occurredAt: { gte: period.start, lt: period.end } }
            : {}),
        },
        _sum: { quantity: true },
      }),
      this.prisma.usageAdjustment.aggregate({
        where: {
          organizationId: params.organizationId,
          resourceType: params.resourceType,
        },
        _sum: { quantityDelta: true },
      }),
      this.prisma.usageReservation.aggregate({
        where: {
          organizationId: params.organizationId,
          resourceType: params.resourceType,
          status: "RESERVED",
          expiresAt: { gt: now },
        },
        _sum: { reservedQuantity: true },
      }),
    ]);

    const rawUsed = (usageAgg._sum.quantity ?? 0n) + (adjustmentAgg._sum.quantityDelta ?? 0n);
    const used = rawUsed > 0n ? rawUsed : 0n;
    const reserved = reservedAgg._sum.reservedQuantity ?? 0n;

    return evaluateQuotaPolicy({
      hardLimit,
      used,
      reserved,
      requested: params.requestedQuantity,
    });
  }

  /**
   * Atomically reserves quota inside a PostgreSQL transaction using `FOR UPDATE` on the organization row
   * so concurrent requests cannot overspend hard limits.
   */
  async reserveQuota(params: {
    readonly organizationId: string;
    readonly workspaceId?: string | null;
    readonly userId?: string | null;
    readonly resourceType: UsageResourceType;
    readonly unit: UsageUnit;
    readonly requestedQuantity: bigint;
    readonly idempotencyKey: string;
    readonly ttlMs?: number;
  }): Promise<{ readonly reservationId: string; readonly evaluation: QuotaEvaluationResult }> {
    if (params.requestedQuantity < 0n) {
      throw appError("VALIDATION_ERROR", "requestedQuantity cannot be negative.", 400);
    }

    const existing = await this.prisma.usageReservation.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
    });
    if (existing) {
      return {
        reservationId: existing.id,
        evaluation: {
          allowed: true,
          hardLimit: null,
          used: 0n,
          reserved: existing.reservedQuantity,
          requested: params.requestedQuantity,
          remaining: null,
          utilizationPercent: 0,
          softWarningTriggered: false,
        },
      };
    }

    const now = new Date();
    const { hardLimit, featureRequired } = await this.getResourceLimit(
      params.organizationId,
      params.resourceType,
    );
    if (featureRequired) {
      await this.billingService.assertOrganizationEntitlement(
        params.organizationId,
        featureRequired,
      );
    }
    const period = await this.resolveBillingPeriod(params.organizationId, now);
    const expiresAt = new Date(now.getTime() + (params.ttlMs ?? 300_000));

    return this.prisma.$transaction(async (tx) => {
      // Serialize concurrent quota checks for this organization
      await tx.$executeRaw`SELECT id FROM organizations WHERE id = ${params.organizationId}::uuid FOR UPDATE`;

      const [usageAgg, adjustmentAgg, reservedAgg] = await Promise.all([
        tx.usageEvent.aggregate({
          where: {
            organizationId: params.organizationId,
            resourceType: params.resourceType,
            isBillable: true,
            ...(params.resourceType !== "DOCUMENT_STORAGE"
              ? { occurredAt: { gte: period.start, lt: period.end } }
              : {}),
          },
          _sum: { quantity: true },
        }),
        tx.usageAdjustment.aggregate({
          where: {
            organizationId: params.organizationId,
            resourceType: params.resourceType,
          },
          _sum: { quantityDelta: true },
        }),
        tx.usageReservation.aggregate({
          where: {
            organizationId: params.organizationId,
            resourceType: params.resourceType,
            status: "RESERVED",
            expiresAt: { gt: now },
          },
          _sum: { reservedQuantity: true },
        }),
      ]);

      const rawUsed = (usageAgg._sum.quantity ?? 0n) + (adjustmentAgg._sum.quantityDelta ?? 0n);
      const used = rawUsed > 0n ? rawUsed : 0n;
      const reserved = reservedAgg._sum.reservedQuantity ?? 0n;

      const evalRes = evaluateQuotaPolicy({
        hardLimit,
        used,
        reserved,
        requested: params.requestedQuantity,
      });

      if (!evalRes.allowed) {
        this.logger.warn(
          {
            event: "quota.rejected",
            organizationId: params.organizationId,
            resourceType: params.resourceType,
            requested: params.requestedQuantity.toString(),
            used: used.toString(),
            reserved: reserved.toString(),
            hardLimit: hardLimit?.toString() ?? null,
          },
          evalRes.reason ?? "Quota exceeded",
        );
        throw appError(
          "RATE_LIMITED",
          evalRes.reason ?? "Organization quota limit exceeded.",
          429,
        );
      }

      const reservation = await tx.usageReservation.create({
        data: {
          organizationId: params.organizationId,
          workspaceId: params.workspaceId ?? null,
          userId: params.userId ?? null,
          resourceType: params.resourceType,
          idempotencyKey: params.idempotencyKey,
          reservedQuantity: params.requestedQuantity,
          unit: params.unit,
          status: "RESERVED",
          billingPeriodStart: period.start,
          billingPeriodEnd: period.end,
          expiresAt,
        },
      });

      return { reservationId: reservation.id, evaluation: evalRes };
    });
  }

  async commitQuota(
    reservationId: string,
    eventInput: Omit<CanonicalUsageEventInput, "billingPeriodStart" | "billingPeriodEnd">,
  ) {
    const resRow = await this.prisma.usageReservation.findUnique({ where: { id: reservationId } });
    if (!resRow) throw appError("NOT_FOUND", "Usage reservation not found.", 404);
    if (resRow.status === "COMMITTED") {
      return this.prisma.usageEvent.findUnique({ where: { idempotencyKey: eventInput.idempotencyKey } });
    }
    if (resRow.status !== "RESERVED") {
      throw appError("CONFLICT", `Reservation is '${resRow.status}' and cannot be committed.`, 409);
    }

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.usageReservation.updateMany({
        where: { id: reservationId, status: "RESERVED" },
        data: {
          status: "COMMITTED",
          committedQuantity: eventInput.quantity,
          committedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        return tx.usageEvent.findUnique({ where: { idempotencyKey: eventInput.idempotencyKey } });
      }

      return this.insertUsageEventInTx(tx, {
        ...eventInput,
        billingPeriodStart: resRow.billingPeriodStart,
        billingPeriodEnd: resRow.billingPeriodEnd,
      });
    });
  }

  async releaseQuota(reservationId: string): Promise<void> {
    await this.prisma.usageReservation.updateMany({
      where: { id: reservationId, status: "RESERVED" },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
  }

  async recordUsageEvent(input: CanonicalUsageEventInput) {
    if (input.quantity < 0n) {
      throw appError("VALIDATION_ERROR", "Usage quantity cannot be negative.", 400);
    }
    const existing = await this.prisma.usageEvent.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return serializeBigInts(existing);

    try {
      const created = await this.prisma.$transaction((tx) => this.insertUsageEventInTx(tx, input));
      return serializeBigInts(created);
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        const deduped = await this.prisma.usageEvent.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (deduped) return serializeBigInts(deduped);
      }
      throw err;
    }
  }

  private async insertUsageEventInTx(
    tx: Prisma.TransactionClient,
    input: CanonicalUsageEventInput,
  ) {
    const existing = await tx.usageEvent.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return existing;

    const occurredAt = input.occurredAt ?? new Date();
    const isBillable = input.isBillable !== false;

    const created = await tx.usageEvent.create({
      data: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? null,
        userId: input.userId ?? null,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        rootExecutionId: input.rootExecutionId ?? null,
        parentExecutionId: input.parentExecutionId ?? null,
        operationId: input.operationId,
        idempotencyKey: input.idempotencyKey,
        resourceType: input.resourceType,
        operation: input.operation,
        provider: input.provider ?? null,
        model: input.model ?? null,
        pricingVersion: input.pricingVersion ?? null,
        quantity: input.quantity,
        unit: input.unit,
        inputTokens: input.inputTokens ?? 0,
        outputTokens: input.outputTokens ?? 0,
        cachedTokens: input.cachedTokens ?? 0,
        estimatedCostPicoUsd: input.estimatedCostPicoUsd,
        actualCostPicoUsd: input.actualCostPicoUsd ?? null,
        estimatedCostMinor: input.estimatedCostMinor,
        actualCostMinor: input.actualCostMinor ?? null,
        currency: input.currency,
        isBillable,
        billingPeriodStart: input.billingPeriodStart,
        billingPeriodEnd: input.billingPeriodEnd,
        metadataJson: (input.metadata ?? {}) as Prisma.InputJsonValue,
        occurredAt,
      },
    });

    if (isBillable) {
      const dayUtc = new Date(
        Date.UTC(occurredAt.getUTCFullYear(), occurredAt.getUTCMonth(), occurredAt.getUTCDate()),
      );
      const wsKey = input.workspaceId ?? "org";
      const provKey = input.provider ?? "none";
      const modelKey = input.model ?? "none";

      await tx.usageAggregateDaily.upsert({
        where: {
          organizationId_workspaceId_day_resourceType_provider_model: {
            organizationId: input.organizationId,
            workspaceId: wsKey,
            day: dayUtc,
            resourceType: input.resourceType,
            provider: provKey,
            model: modelKey,
          },
        },
        create: {
          organizationId: input.organizationId,
          workspaceId: wsKey,
          day: dayUtc,
          resourceType: input.resourceType,
          provider: provKey,
          model: modelKey,
          totalQuantity: input.quantity,
          totalInputTokens: BigInt(input.inputTokens ?? 0),
          totalOutputTokens: BigInt(input.outputTokens ?? 0),
          totalCachedTokens: BigInt(input.cachedTokens ?? 0),
          totalEstimatedPicoUsd: input.estimatedCostPicoUsd,
          totalEstimatedMinor: input.estimatedCostMinor,
          eventCount: 1,
        },
        update: {
          totalQuantity: { increment: input.quantity },
          totalInputTokens: { increment: BigInt(input.inputTokens ?? 0) },
          totalOutputTokens: { increment: BigInt(input.outputTokens ?? 0) },
          totalCachedTokens: { increment: BigInt(input.cachedTokens ?? 0) },
          totalEstimatedPicoUsd: { increment: input.estimatedCostPicoUsd },
          totalEstimatedMinor: { increment: input.estimatedCostMinor },
          eventCount: { increment: 1 },
        },
      });

      await tx.usageAggregateMonthly.upsert({
        where: {
          organizationId_periodStart_resourceType: {
            organizationId: input.organizationId,
            periodStart: input.billingPeriodStart,
            resourceType: input.resourceType,
          },
        },
        create: {
          organizationId: input.organizationId,
          periodStart: input.billingPeriodStart,
          periodEnd: input.billingPeriodEnd,
          resourceType: input.resourceType,
          totalQuantity: input.quantity,
          totalEstimatedPicoUsd: input.estimatedCostPicoUsd,
          totalEstimatedMinor: input.estimatedCostMinor,
          eventCount: 1,
        },
        update: {
          totalQuantity: { increment: input.quantity },
          totalEstimatedPicoUsd: { increment: input.estimatedCostPicoUsd },
          totalEstimatedMinor: { increment: input.estimatedCostMinor },
          eventCount: { increment: 1 },
        },
      });
    }

    return created;
  }

  async recordUsageAdjustment(params: {
    readonly organizationId: string;
    readonly referenceEventId?: string;
    readonly resourceType: UsageResourceType;
    readonly quantityDelta: bigint;
    readonly costDeltaMinor?: bigint;
    readonly reason: string;
    readonly createdById?: string;
    readonly idempotencyKey: string;
  }) {
    const existing = await this.prisma.usageAdjustment.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
    });
    if (existing) return serializeBigInts(existing);

    const row = await this.prisma.usageAdjustment.create({
      data: {
        organizationId: params.organizationId,
        referenceEventId: params.referenceEventId ?? null,
        resourceType: params.resourceType,
        quantityDelta: params.quantityDelta,
        costDeltaMinor: params.costDeltaMinor ?? 0n,
        currency: "USD",
        reason: params.reason,
        createdById: params.createdById ?? null,
        idempotencyKey: params.idempotencyKey,
      },
    });
    return serializeBigInts(row);
  }

  async getOrganizationQuotaStatus(organizationId: string) {
    const period = await this.resolveBillingPeriod(organizationId);
    const types: UsageResourceType[] = [
      "AI_TOKENS",
      "TOOL_EXECUTION",
      "AGENT_EXECUTION",
      "BROWSER_RESEARCH",
      "WORKFLOW_EXECUTION",
      "DOCUMENT_STORAGE",
    ];

    const entries = await Promise.all(
      types.map(async (rt) => {
        const evalRes = await this.checkQuota({
          organizationId,
          resourceType: rt,
          requestedQuantity: 0n,
        });
        return { resourceType: rt, ...evalRes };
      }),
    );

    return serializeBigInts({ period, quotas: entries });
  }

  async getOrganizationUsageSummary(organizationId: string) {
    const period = await this.resolveBillingPeriod(organizationId);
    const monthly = await this.prisma.usageAggregateMonthly.findMany({
      where: { organizationId, periodStart: period.start },
    });
    const events = await this.prisma.usageEvent.aggregate({
      where: {
        organizationId,
        isBillable: true,
        occurredAt: { gte: period.start, lt: period.end },
      },
      _sum: {
        inputTokens: true,
        outputTokens: true,
        cachedTokens: true,
        estimatedCostPicoUsd: true,
        actualCostPicoUsd: true,
        estimatedCostMinor: true,
      },
      _count: { id: true },
    });

    return serializeBigInts({
      period,
      eventCount: events._count.id,
      totals: events._sum,
      byResourceType: monthly,
    });
  }

  async getOrganizationUsageHistory(organizationId: string, limit = 50, offset = 0) {
    const rows = await this.prisma.usageEvent.findMany({
      where: { organizationId },
      orderBy: { occurredAt: "desc" },
      take: Math.min(100, Math.max(1, limit)),
      skip: Math.max(0, offset),
    });
    return serializeBigInts(rows);
  }

  async getOrganizationBreakdown(organizationId: string) {
    const period = await this.resolveBillingPeriod(organizationId);
    const daily = await this.prisma.usageAggregateDaily.findMany({
      where: { organizationId, day: { gte: period.start, lt: period.end } },
      orderBy: { day: "desc" },
      take: 200,
    });
    return serializeBigInts(daily);
  }

  async reconcileOrganizationUsage(organizationId: string) {
    const period = await this.resolveBillingPeriod(organizationId);
    const [eventsGrouped, monthlyRows] = await Promise.all([
      this.prisma.usageEvent.groupBy({
        by: ["resourceType"],
        where: {
          organizationId,
          isBillable: true,
          billingPeriodStart: period.start,
          billingPeriodEnd: period.end,
        },
        _sum: { quantity: true },
      }),
      this.prisma.usageAggregateMonthly.findMany({
        where: { organizationId, periodStart: period.start },
      }),
    ]);

    const evMap = new Map(eventsGrouped.map((g) => [g.resourceType, g._sum.quantity ?? 0n]));
    const aggMap = new Map(monthlyRows.map((m) => [m.resourceType, m.totalQuantity]));
    const allTypes = new Set([...evMap.keys(), ...aggMap.keys()]);

    const result = reconcileUsageAggregates(
      Array.from(allTypes).map((rt) => ({
        resourceType: rt as UsageResourceType,
        eventQuantity: evMap.get(rt) ?? 0n,
        aggregateQuantity: aggMap.get(rt) ?? 0n,
      })),
    );

    const run = await this.prisma.usageReconciliationRun.create({
      data: {
        organizationId,
        periodStart: period.start,
        periodEnd: period.end,
        eventTotalQuantity: result.eventTotalQuantity,
        aggregateTotalQuantity: result.aggregateTotalQuantity,
        discrepancyCount: result.discrepancies.length,
        status: result.matched ? "MATCHED" : "DISCREPANCY_FOUND",
        reportJson: serializeBigInts(result) as unknown as Prisma.InputJsonValue,
      },
    });

    return serializeBigInts({ run, result });
  }

  async expireStaleReservations(now: Date = new Date()): Promise<number> {
    const expired = await this.prisma.usageReservation.updateMany({
      where: { status: "RESERVED", expiresAt: { lt: now } },
      data: { status: "EXPIRED" },
    });
    if (expired.count > 0) {
      this.logger.warn({ expiredCount: expired.count }, "usage_stale_reservations_expired");
    }
    return expired.count;
  }

  generateOperationId(): string {
    return randomUUID();
  }
}
