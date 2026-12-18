import { randomUUID } from "node:crypto";
import { appError } from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import {
  assertRefundWithinBalance,
  assertSubscriptionTransition,
  calculateInvoiceTotals,
  LocalTestPaymentAdapter,
  reconcilePayments,
  resolveEffectiveEntitlements,
  type EntitlementKey,
  type NormalizedEntitlement,
  type PaymentGatewayAdapter,
  type PaymentStatus,
  type PlanFeatureSpec,
  type SubscriptionStatus,
  type TaxConfig,
} from "@nexvision/billing";
import type { BillingInterval, Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { assertPermission, resolveOrganizationAccess } from "../rbac/policy.js";
import type { AuditContext } from "../tenancy/tenancyService.js";

const addPeriod = (from: Date, interval: BillingInterval): Date => {
  const d = new Date(from.getTime());
  if (interval === "ANNUAL") {
    d.setUTCFullYear(d.getUTCFullYear() + 1);
  } else {
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return d;
};

const serializeBigInts = <T>(val: T): T =>
  JSON.parse(
    JSON.stringify(val, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  ) as T;

export class BillingService {
  private readonly adapter: PaymentGatewayAdapter | null;
  private readonly taxConfig?: TaxConfig;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly logger: AppLogger,
    customAdapter?: PaymentGatewayAdapter,
  ) {
    if (customAdapter) {
      this.adapter = customAdapter;
    } else if (config.nodeEnv !== "production") {
      this.adapter = new LocalTestPaymentAdapter();
    } else {
      // No production gateway is configured until an official provider adapter is supplied
      this.adapter = null;
    }

    if (config.billingTaxBasisPoints > 0) {
      this.taxConfig = {
        rateBasisPoints: config.billingTaxBasisPoints,
        taxLabel: config.billingTaxLabel,
      };
    }
  }

  private requireAdapter(): PaymentGatewayAdapter {
    if (!this.adapter) {
      throw appError(
        "PROVIDER_ERROR",
        "No production payment gateway adapter is configured in this environment.",
        501,
      );
    }
    return this.adapter;
  }

  async listPlans() {
    const plans = await this.prisma.plan.findMany({
      where: { status: "ACTIVE" },
      include: {
        prices: { where: { isActive: true }, orderBy: { version: "desc" } },
        features: { orderBy: { featureKey: "asc" } },
      },
      orderBy: { createdAt: "asc" },
    });
    return serializeBigInts(plans);
  }

  async getPlan(planId: string) {
    const plan = await this.prisma.plan.findUnique({
      where: { id: planId },
      include: {
        prices: { where: { isActive: true }, orderBy: { version: "desc" } },
        features: { orderBy: { featureKey: "asc" } },
      },
    });
    if (!plan) throw appError("NOT_FOUND", "Plan not found.", 404);
    return serializeBigInts(plan);
  }

  async resolveOrganizationEntitlements(
    organizationId: string,
    now: Date = new Date(),
  ): Promise<ReadonlyArray<NormalizedEntitlement>> {
    const [sub, overrides] = await Promise.all([
      this.prisma.subscription.findFirst({
        where: { organizationId },
        orderBy: { updatedAt: "desc" },
        include: {
          plan: { include: { features: true } },
        },
      }),
      this.prisma.entitlement.findMany({
        where: { organizationId, isOverride: true },
      }),
    ]);

    const planFeatures: PlanFeatureSpec[] = (sub?.plan.features ?? []).map((f) => ({
      featureKey: f.featureKey as EntitlementKey,
      valueType: f.valueType as "BOOLEAN" | "LIMIT" | "TEXT",
      ...(f.boolValue !== null ? { boolValue: f.boolValue } : {}),
      ...(f.limitValue !== null ? { limitValue: f.limitValue } : {}),
      ...(f.textValue !== null ? { textValue: f.textValue } : {}),
    }));

    const resolved = resolveEffectiveEntitlements({
      subscriptionStatus: (sub?.status as SubscriptionStatus | undefined) ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
      trialEndsAt: sub?.trialEndsAt ?? null,
      gracePeriodEndsAt: sub?.gracePeriodEndsAt ?? null,
      now,
      planFeatures,
      overrides: overrides.map((o) => ({
        featureKey: o.featureKey as EntitlementKey,
        boolValue: o.boolValue,
        limitValue: o.limitValue,
        textValue: o.textValue,
        expiresAt: o.expiresAt,
      })),
    });

    return serializeBigInts(Array.from(resolved.values()));
  }

  async assertOrganizationEntitlement(
    organizationId: string,
    featureKey: EntitlementKey,
  ): Promise<NormalizedEntitlement> {
    const list = await this.resolveOrganizationEntitlements(organizationId);
    const match = list.find((e) => e.featureKey === featureKey);
    if (!match || !match.allowed) {
      throw appError(
        "FORBIDDEN",
        `Current subscription plan does not include entitlement '${featureKey}'.`,
        403,
      );
    }
    return match;
  }

  async getOrganizationSubscription(organizationId: string, userId: string) {
    const access = await resolveOrganizationAccess(this.prisma, userId, organizationId);
    assertPermission(access.permissions, "billing:read");

    const [subscription, entitlements] = await Promise.all([
      this.prisma.subscription.findFirst({
        where: { organizationId },
        orderBy: { updatedAt: "desc" },
        include: {
          plan: true,
          planPrice: true,
          items: true,
          events: { orderBy: { createdAt: "desc" }, take: 20 },
        },
      }),
      this.resolveOrganizationEntitlements(organizationId),
    ]);

    return serializeBigInts({ subscription, entitlements });
  }

  async initiateCheckoutOrActivate(params: {
    readonly organizationId: string;
    readonly planId: string;
    readonly interval: BillingInterval;
    readonly startTrial?: boolean;
    readonly successUrl?: string;
    readonly cancelUrl?: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "billing:manage");

    const org = await this.prisma.organization.findUniqueOrThrow({
      where: { id: params.organizationId },
    });
    if (org.status === "SUSPENDED") {
      throw appError("FORBIDDEN", "Cannot modify billing for a suspended organization.", 403);
    }

    const plan = await this.prisma.plan.findUnique({
      where: { id: params.planId },
      include: { prices: { where: { isActive: true, interval: params.interval }, orderBy: { version: "desc" }, take: 1 } },
    });
    if (!plan || plan.status !== "ACTIVE") {
      throw appError("NOT_FOUND", "Active plan not found.", 404);
    }

    if (plan.isCustomEnterprise) {
      throw appError(
        "VALIDATION_ERROR",
        "Custom Enterprise subscriptions require negotiated contract provisioning.",
        400,
      );
    }

    const price = plan.prices[0];
    if (!price || price.unitAmountMinor === null) {
      throw appError(
        "NOT_FOUND",
        `No active price configured for plan '${plan.slug}' (${params.interval}).`,
        404,
      );
    }

    const unitMinor = price.unitAmountMinor;
    const now = new Date();
    const periodEnd = addPeriod(now, params.interval);
    const isFree = unitMinor === 0n;
    const isTrial = Boolean(params.startTrial && plan.trialDays > 0 && !isFree);
    const trialEndsAt = isTrial ? new Date(now.getTime() + plan.trialDays * 86400_000) : null;

    if (isFree || isTrial) {
      const result = await this.prisma.$transaction(async (tx) => {
        const existingSub = await tx.subscription.findFirst({
          where: { organizationId: org.id, status: { notIn: ["EXPIRED", "CANCELED"] } },
          orderBy: { updatedAt: "desc" },
        });
        if (existingSub) {
          assertSubscriptionTransition(existingSub.status as SubscriptionStatus, isTrial ? "TRIALING" : "ACTIVE");
        }

        const nextStatus = isTrial ? "TRIALING" : "ACTIVE";
        const sub = existingSub
          ? await tx.subscription.update({
              where: { id: existingSub.id },
              data: {
                planId: plan.id,
                planPriceId: price.id,
                status: nextStatus,
                interval: params.interval,
                currency: price.currency,
                currentPeriodStart: now,
                currentPeriodEnd: trialEndsAt ?? periodEnd,
                trialEndsAt,
                cancelAtPeriodEnd: false,
                version: { increment: 1 },
              },
            })
          : await tx.subscription.create({
              data: {
                organizationId: org.id,
                planId: plan.id,
                planPriceId: price.id,
                status: nextStatus,
                interval: params.interval,
                currency: price.currency,
                currentPeriodStart: now,
                currentPeriodEnd: trialEndsAt ?? periodEnd,
                trialEndsAt,
              },
            });

        await tx.subscriptionItem.create({
          data: {
            subscriptionId: sub.id,
            planId: plan.id,
            planPriceId: price.id,
            quantity: 1,
            unitAmountMinor: unitMinor,
            currency: price.currency,
          },
        });

        await tx.subscriptionEvent.create({
          data: {
            subscriptionId: sub.id,
            organizationId: org.id,
            eventType: isTrial ? "subscription.trial_started" : "subscription.free_activated",
            fromStatus: existingSub?.status ?? null,
            toStatus: nextStatus,
            actorUserId: params.audit.actorUserId,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: org.id,
            actorUserId: params.audit.actorUserId,
            action: "billing.subscription_activated",
            resourceType: "subscription",
            resourceId: sub.id,
            correlationId: params.audit.correlationId,
            ipAddress: params.audit.ipAddress,
            metadataJson: { planSlug: plan.slug, status: nextStatus },
          },
        });

        return { subscription: sub, checkout: null, invoice: null };
      });
      return serializeBigInts(result);
    }

    // Paid checkout requires a payment adapter
    const adapter = this.requireAdapter();
    const actor = await this.prisma.user.findUniqueOrThrow({
      where: { id: params.audit.actorUserId },
      select: { email: true },
    });

    let customer = await this.prisma.billingCustomer.findUnique({
      where: { organizationId: org.id },
    });
    if (!customer) {
      const extCus = await adapter.createCustomer({
        organizationId: org.id,
        name: org.name,
        email: actor.email,
      });
      customer = await this.prisma.billingCustomer.create({
        data: {
          organizationId: org.id,
          provider: adapter.providerName,
          externalCustomerId: extCus.externalCustomerId,
          billingEmail: actor.email,
        },
      });
    }

    const totals = calculateInvoiceTotals(
      [{ description: `${plan.name} (${params.interval})`, quantity: 1, unitAmountMinor: unitMinor, lineType: "CHARGE" }],
      this.taxConfig,
    );

    const invoiceId = randomUUID();
    const invoiceCount = await this.prisma.invoice.count();
    const invoiceNumber = `NV-${now.getUTCFullYear()}-${String(invoiceCount + 1).padStart(6, "0")}-${randomUUID().slice(0, 4).toUpperCase()}`;

    const checkout = await adapter.createCheckoutSession({
      organizationId: org.id,
      externalCustomerId: customer.externalCustomerId,
      planSlug: plan.slug,
      amountMinor: totals.totalMinor,
      currency: price.currency,
      invoiceId,
      successUrl: params.successUrl ?? `${this.config.appOrigin}/billing?checkout=success`,
      cancelUrl: params.cancelUrl ?? `${this.config.appOrigin}/billing?checkout=canceled`,
    });

    const created = await this.prisma.$transaction(async (tx) => {
      const existingSub = await tx.subscription.findFirst({
        where: { organizationId: org.id, status: { notIn: ["EXPIRED", "CANCELED"] } },
        orderBy: { updatedAt: "desc" },
      });

      const sub = existingSub
        ? existingSub
        : await tx.subscription.create({
            data: {
              organizationId: org.id,
              planId: plan.id,
              planPriceId: price.id,
              status: "INCOMPLETE",
              interval: params.interval,
              currency: price.currency,
              currentPeriodStart: now,
              currentPeriodEnd: periodEnd,
            },
          });

      await tx.subscriptionItem.create({
        data: {
          subscriptionId: sub.id,
          planId: plan.id,
          planPriceId: price.id,
          quantity: 1,
          unitAmountMinor: unitMinor,
          currency: price.currency,
        },
      });

      const invoice = await tx.invoice.create({
        data: {
          id: invoiceId,
          invoiceNumber,
          organizationId: org.id,
          subscriptionId: sub.id,
          billingCustomerId: customer!.id,
          status: "OPEN",
          currency: price.currency,
          subtotalMinor: totals.subtotalMinor,
          taxMinor: totals.taxMinor,
          discountMinor: totals.discountMinor,
          totalMinor: totals.totalMinor,
          amountPaidMinor: 0n,
          amountDueMinor: totals.totalMinor,
          periodStart: now,
          periodEnd,
          dueAt: new Date(now.getTime() + 7 * 86400_000),
          lines: {
            create: [
              {
                description: `${plan.name} (${params.interval})`,
                quantity: 1,
                unitAmountMinor: unitMinor,
                amountMinor: totals.subtotalMinor,
                lineType: "CHARGE",
              },
              ...(totals.taxMinor > 0n
                ? [
                    {
                      description: this.taxConfig?.taxLabel ?? "Tax",
                      quantity: 1,
                      unitAmountMinor: totals.taxMinor,
                      amountMinor: totals.taxMinor,
                      lineType: "TAX",
                    },
                  ]
                : []),
            ],
          },
        },
        include: { lines: true },
      });

      const payment = await tx.payment.create({
        data: {
          organizationId: org.id,
          invoiceId: invoice.id,
          provider: adapter.providerName,
          externalPaymentId: checkout.externalPaymentId,
          status: "PENDING",
          currency: price.currency,
          amountMinor: totals.totalMinor,
        },
      });

      await tx.paymentAttempt.create({
        data: {
          paymentId: payment.id,
          attemptNumber: 1,
          status: "PENDING",
          externalAttemptId: checkout.externalSessionId,
        },
      });

      await tx.billingLedgerEntry.create({
        data: {
          organizationId: org.id,
          invoiceId: invoice.id,
          entryType: "CHARGE",
          amountMinor: totals.totalMinor,
          currency: price.currency,
          idempotencyKey: `charge:${invoice.id}`,
          description: `Issued invoice ${invoice.invoiceNumber} for ${plan.name}`,
        },
      });

      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: sub.id,
          organizationId: org.id,
          eventType: "subscription.checkout_initiated",
          fromStatus: existingSub?.status ?? null,
          toStatus: sub.status,
          actorUserId: params.audit.actorUserId,
          metadataJson: { targetPlanId: plan.id, invoiceId: invoice.id },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: org.id,
          actorUserId: params.audit.actorUserId,
          action: "billing.checkout_initiated",
          resourceType: "invoice",
          resourceId: invoice.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { planSlug: plan.slug, invoiceNumber: invoice.invoiceNumber },
        },
      });

      return { subscription: sub, invoice, payment, checkout };
    });

    return serializeBigInts(created);
  }

  async changePlan(params: {
    readonly organizationId: string;
    readonly planId: string;
    readonly interval: BillingInterval;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "billing:manage");

    const sub = await this.prisma.subscription.findFirst({
      where: { organizationId: params.organizationId, status: { in: ["ACTIVE", "TRIALING", "CANCEL_AT_PERIOD_END"] } },
      orderBy: { updatedAt: "desc" },
    });
    if (!sub) {
      return this.initiateCheckoutOrActivate({
        organizationId: params.organizationId,
        planId: params.planId,
        interval: params.interval,
        audit: params.audit,
      });
    }

    const plan = await this.prisma.plan.findUnique({
      where: { id: params.planId },
      include: { prices: { where: { isActive: true, interval: params.interval }, orderBy: { version: "desc" }, take: 1 } },
    });
    if (!plan || plan.status !== "ACTIVE" || !plan.prices[0]) {
      throw appError("NOT_FOUND", "Target plan/interval not available.", 404);
    }

    const targetPrice = plan.prices[0];
    if (targetPrice.unitAmountMinor && targetPrice.unitAmountMinor > 0n) {
      // Paid upgrade/change creates checkout & invoice pending verified payment webhook
      const checkoutRes = await this.initiateCheckoutOrActivate({
        organizationId: params.organizationId,
        planId: plan.id,
        interval: params.interval,
        audit: params.audit,
      });
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: {
          planId: plan.id,
          planPriceId: targetPrice.id,
          interval: params.interval,
          version: { increment: 1 },
        },
      });
      return checkoutRes;
    }

    // Downgrade to FREE preserves remainder of period or transitions immediately without paid charge
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.subscription.update({
        where: { id: sub.id },
        data: {
          planId: plan.id,
          planPriceId: targetPrice.id,
          interval: params.interval,
          status: "ACTIVE",
          cancelAtPeriodEnd: false,
          version: { increment: 1 },
        },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: sub.id,
          organizationId: params.organizationId,
          eventType: "subscription.plan_changed",
          fromStatus: sub.status,
          toStatus: "ACTIVE",
          actorUserId: params.audit.actorUserId,
          metadataJson: { planSlug: plan.slug },
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "billing.plan_changed",
          resourceType: "subscription",
          resourceId: sub.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { planSlug: plan.slug },
        },
      });
      return next;
    });
    return serializeBigInts({ subscription: updated });
  }

  async cancelSubscription(params: {
    readonly organizationId: string;
    readonly immediate?: boolean;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "billing:manage");

    const sub = await this.prisma.subscription.findFirst({
      where: {
        organizationId: params.organizationId,
        status: { in: ["TRIALING", "ACTIVE", "PAST_DUE", "PAUSED", "CANCEL_AT_PERIOD_END"] },
      },
      orderBy: { updatedAt: "desc" },
    });
    if (!sub) throw appError("NOT_FOUND", "No active subscription found.", 404);

    const targetStatus: SubscriptionStatus = params.immediate
      ? "CANCELED"
      : "CANCEL_AT_PERIOD_END";
    assertSubscriptionTransition(sub.status as SubscriptionStatus, targetStatus);

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.subscription.update({
        where: { id: sub.id },
        data: {
          status: targetStatus,
          cancelAtPeriodEnd: !params.immediate,
          canceledAt: new Date(),
          version: { increment: 1 },
        },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: sub.id,
          organizationId: params.organizationId,
          eventType: params.immediate
            ? "subscription.canceled_immediately"
            : "subscription.cancel_scheduled",
          fromStatus: sub.status,
          toStatus: targetStatus,
          actorUserId: params.audit.actorUserId,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "billing.subscription_canceled",
          resourceType: "subscription",
          resourceId: sub.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { immediate: Boolean(params.immediate) },
        },
      });
      return next;
    });
    return serializeBigInts({ subscription: updated });
  }

  async reactivateSubscription(params: {
    readonly organizationId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "billing:manage");

    const sub = await this.prisma.subscription.findFirst({
      where: { organizationId: params.organizationId, status: { in: ["CANCEL_AT_PERIOD_END", "PAUSED"] } },
      orderBy: { updatedAt: "desc" },
    });
    if (!sub) throw appError("NOT_FOUND", "No eligible subscription to reactivate.", 404);

    assertSubscriptionTransition(sub.status as SubscriptionStatus, "ACTIVE");

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.subscription.update({
        where: { id: sub.id },
        data: { status: "ACTIVE", cancelAtPeriodEnd: false, canceledAt: null, version: { increment: 1 } },
      });
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: sub.id,
          organizationId: params.organizationId,
          eventType: "subscription.reactivated",
          fromStatus: sub.status,
          toStatus: "ACTIVE",
          actorUserId: params.audit.actorUserId,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "billing.subscription_reactivated",
          resourceType: "subscription",
          resourceId: sub.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
        },
      });
      return next;
    });
    return serializeBigInts({ subscription: updated });
  }

  async listInvoices(organizationId: string, userId: string) {
    const access = await resolveOrganizationAccess(this.prisma, userId, organizationId);
    assertPermission(access.permissions, "billing:read");
    const invoices = await this.prisma.invoice.findMany({
      where: { organizationId },
      include: { lines: true, payments: true },
      orderBy: { issuedAt: "desc" },
      take: 100,
    });
    return serializeBigInts(invoices);
  }

  async getInvoice(organizationId: string, invoiceId: string, userId: string) {
    const access = await resolveOrganizationAccess(this.prisma, userId, organizationId);
    assertPermission(access.permissions, "billing:read");
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, organizationId },
      include: { lines: true, payments: { include: { attempts: true, refunds: true } } },
    });
    if (!invoice) throw appError("NOT_FOUND", "Invoice not found.", 404);
    return serializeBigInts(invoice);
  }

  async listPayments(organizationId: string, userId: string) {
    const access = await resolveOrganizationAccess(this.prisma, userId, organizationId);
    assertPermission(access.permissions, "billing:read");
    const payments = await this.prisma.payment.findMany({
      where: { organizationId },
      include: { attempts: true, refunds: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return serializeBigInts(payments);
  }

  async processRefund(params: {
    readonly organizationId: string;
    readonly paymentId: string;
    readonly amountMinor: bigint;
    readonly reason: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "billing:manage");

    const payment = await this.prisma.payment.findFirst({
      where: { id: params.paymentId, organizationId: params.organizationId },
    });
    if (!payment) throw appError("NOT_FOUND", "Payment not found.", 404);
    if (!["SUCCEEDED", "PARTIALLY_REFUNDED"].includes(payment.status)) {
      throw appError("CONFLICT", `Payment in status '${payment.status}' cannot be refunded.`, 409);
    }

    const nextRefundedTotal = assertRefundWithinBalance({
      paymentAmountMinor: payment.amountMinor,
      alreadyRefundedMinor: payment.refundedMinor,
      requestedRefundMinor: params.amountMinor,
    });

    const adapter = this.requireAdapter();
    const extRefund = await adapter.refundPayment({
      externalPaymentId: payment.externalPaymentId ?? payment.id,
      amountMinor: params.amountMinor,
      currency: payment.currency,
      reason: params.reason,
    });

    const result = await this.prisma.$transaction(async (tx) => {
      // Optimistic guard against concurrent over-refunding
      const claimed = await tx.payment.updateMany({
        where: {
          id: payment.id,
          refundedMinor: payment.refundedMinor,
        },
        data: {
          refundedMinor: nextRefundedTotal,
          status: nextRefundedTotal >= payment.amountMinor ? "REFUNDED" : "PARTIALLY_REFUNDED",
        },
      });
      if (claimed.count !== 1) {
        throw appError("CONFLICT", "Concurrent refund conflict detected.", 409);
      }

      const refund = await tx.refund.create({
        data: {
          organizationId: params.organizationId,
          paymentId: payment.id,
          invoiceId: payment.invoiceId,
          provider: adapter.providerName,
          externalRefundId: extRefund.externalRefundId,
          amountMinor: params.amountMinor,
          currency: payment.currency,
          status: extRefund.status,
          reason: params.reason,
          createdById: params.audit.actorUserId,
        },
      });

      await tx.billingLedgerEntry.create({
        data: {
          organizationId: params.organizationId,
          invoiceId: payment.invoiceId,
          paymentId: payment.id,
          refundId: refund.id,
          entryType: "REFUND",
          amountMinor: -params.amountMinor,
          currency: payment.currency,
          idempotencyKey: `refund:${refund.id}`,
          description: `Refund processed: ${params.reason}`,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "billing.refund_created",
          resourceType: "refund",
          resourceId: refund.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { amountMinor: params.amountMinor.toString(), currency: payment.currency },
        },
      });

      return refund;
    });

    return serializeBigInts({ refund: result });
  }

  async reconcileOrganization(organizationId: string, userId: string) {
    const access = await resolveOrganizationAccess(this.prisma, userId, organizationId);
    assertPermission(access.permissions, "billing:read");

    const adapter = this.requireAdapter();
    const payments = await this.prisma.payment.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    const providerSnapshots = await Promise.all(
      payments
        .filter((p) => Boolean(p.externalPaymentId))
        .map(async (p) => {
          const snap = await adapter.retrievePaymentStatus(p.externalPaymentId!);
          return {
            externalPaymentId: p.externalPaymentId!,
            status: snap.status,
            amountMinor: snap.amountMinor,
            currency: snap.currency,
          };
        }),
    );

    const report = reconcilePayments(
      payments.map((p) => ({
        paymentId: p.id,
        externalPaymentId: p.externalPaymentId,
        status: p.status as PaymentStatus,
        amountMinor: p.amountMinor,
        currency: p.currency,
      })),
      providerSnapshots,
    );

    return serializeBigInts(report);
  }

  async ingestWebhook(params: {
    readonly provider: string;
    readonly rawBody: string;
    readonly signatureHeader: string;
    readonly timestampHeader?: string;
    readonly webhookSecret: string;
  }) {
    const adapter = this.requireAdapter();
    if (params.provider !== adapter.providerName) {
      throw appError("NOT_FOUND", `Payment provider '${params.provider}' is not enabled.`, 404);
    }

    const event = adapter.verifyAndNormalizeWebhook({
      rawBody: params.rawBody,
      signatureHeader: params.signatureHeader,
      ...(params.timestampHeader !== undefined ? { timestampHeader: params.timestampHeader } : {}),
      webhookSecret: params.webhookSecret,
    });

    if (!event.externalEventId) {
      throw appError("VALIDATION_ERROR", "Webhook payload missing external event ID.", 400);
    }

    // Durable idempotency check/insert before processing
    let webhookRow;
    try {
      webhookRow = await this.prisma.billingWebhookEvent.create({
        data: {
          provider: event.provider,
          externalEventId: event.externalEventId,
          eventType: event.eventType,
          signatureVerified: true,
          status: "RECEIVED",
          payloadJson: event.rawPayload as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") {
        return { deduplicated: true, externalEventId: event.externalEventId };
      }
      throw err;
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.billingWebhookEvent.updateMany({
          where: { id: webhookRow.id, status: "RECEIVED" },
          data: { status: "PROCESSING", attempts: { increment: 1 } },
        });
        if (claimed.count !== 1) return;

        if (event.eventType === "payment.succeeded" && (event.externalPaymentId || event.invoiceId)) {
          const payment = await tx.payment.findFirst({
            where: event.externalPaymentId
              ? { provider: event.provider, externalPaymentId: event.externalPaymentId }
              : { invoiceId: event.invoiceId! },
            include: { invoice: true },
          });
          if (payment && payment.status !== "SUCCEEDED") {
            const now = new Date();
            await tx.payment.update({
              where: { id: payment.id },
              data: { status: "SUCCEEDED", paidAt: now },
            });
            await tx.invoice.update({
              where: { id: payment.invoiceId },
              data: {
                status: "PAID",
                amountPaidMinor: payment.invoice.totalMinor,
                amountDueMinor: 0n,
                paidAt: now,
              },
            });
            await tx.billingLedgerEntry.upsert({
              where: { idempotencyKey: `payment:${payment.id}` },
              update: {},
              create: {
                organizationId: payment.organizationId,
                invoiceId: payment.invoiceId,
                paymentId: payment.id,
                entryType: "PAYMENT",
                amountMinor: -payment.amountMinor,
                currency: payment.currency,
                idempotencyKey: `payment:${payment.id}`,
                description: `Verified webhook payment ${event.externalEventId}`,
              },
            });
            if (payment.invoice.subscriptionId) {
              const sub = await tx.subscription.findUnique({
                where: { id: payment.invoice.subscriptionId },
              });
              if (sub && sub.status !== "ACTIVE") {
                assertSubscriptionTransition(sub.status as SubscriptionStatus, "ACTIVE");
                await tx.subscription.update({
                  where: { id: sub.id },
                  data: {
                    status: "ACTIVE",
                    gracePeriodEndsAt: null,
                    currentPeriodEnd: addPeriod(now, sub.interval),
                    version: { increment: 1 },
                  },
                });
                await tx.subscriptionEvent.create({
                  data: {
                    subscriptionId: sub.id,
                    organizationId: sub.organizationId,
                    eventType: "subscription.activated_by_payment",
                    fromStatus: sub.status,
                    toStatus: "ACTIVE",
                  },
                });
              }
            }
          }
        } else if (
          event.eventType === "payment.failed" &&
          (event.externalPaymentId || event.invoiceId)
        ) {
          const payment = await tx.payment.findFirst({
            where: event.externalPaymentId
              ? { provider: event.provider, externalPaymentId: event.externalPaymentId }
              : { invoiceId: event.invoiceId! },
            include: { invoice: true },
          });
          if (payment && payment.status === "PENDING") {
            const attemptCount = await tx.paymentAttempt.count({ where: { paymentId: payment.id } });
            await tx.payment.update({
              where: { id: payment.id },
              data: {
                status: "FAILED",
                failureCode: event.failureCode ?? "PAYMENT_FAILED",
                failureMessage: event.failureMessage ?? "Payment declined",
              },
            });
            await tx.paymentAttempt.create({
              data: {
                paymentId: payment.id,
                attemptNumber: attemptCount + 1,
                status: "FAILED",
                errorCode: event.failureCode ?? "PAYMENT_FAILED",
                errorMessage: event.failureMessage ?? "Payment declined",
              },
            });
            await tx.invoice.update({
              where: { id: payment.invoiceId },
              data: { status: "PAST_DUE" },
            });
            if (payment.invoice.subscriptionId) {
              const sub = await tx.subscription.findUnique({
                where: { id: payment.invoice.subscriptionId },
              });
              if (sub && ["TRIALING", "ACTIVE"].includes(sub.status)) {
                const graceEnd = new Date(
                  Date.now() + this.config.billingGracePeriodDays * 86400_000,
                );
                await tx.subscription.update({
                  where: { id: sub.id },
                  data: { status: "PAST_DUE", gracePeriodEndsAt: graceEnd, version: { increment: 1 } },
                });
                await tx.subscriptionEvent.create({
                  data: {
                    subscriptionId: sub.id,
                    organizationId: sub.organizationId,
                    eventType: "subscription.past_due_payment_failed",
                    fromStatus: sub.status,
                    toStatus: "PAST_DUE",
                  },
                });
              }
            }
          }
        } else if (event.eventType === "subscription.canceled" && event.subscriptionId) {
          const sub = await tx.subscription.findUnique({ where: { id: event.subscriptionId } });
          if (sub && sub.status !== "CANCELED" && sub.status !== "EXPIRED") {
            await tx.subscription.update({
              where: { id: sub.id },
              data: { status: "CANCELED", canceledAt: new Date(), version: { increment: 1 } },
            });
            await tx.subscriptionEvent.create({
              data: {
                subscriptionId: sub.id,
                organizationId: sub.organizationId,
                eventType: "subscription.canceled_by_webhook",
                fromStatus: sub.status,
                toStatus: "CANCELED",
              },
            });
          }
        }

        await tx.billingWebhookEvent.update({
          where: { id: webhookRow.id },
          data: { status: "PROCESSED", processedAt: new Date() },
        });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Webhook processing failure";
      await this.prisma.billingWebhookEvent.update({
        where: { id: webhookRow.id },
        data: { status: "FAILED", errorMessage: msg.slice(0, 500) },
      });
      throw err;
    }

    return { deduplicated: false, externalEventId: event.externalEventId, eventType: event.eventType };
  }

  async runBackgroundBillingTick(now: Date = new Date()): Promise<{
    readonly trialsExpired: number;
    readonly graceExpired: number;
    readonly cancelCompleted: number;
  }> {
    const [trials, grace, cancels] = await this.prisma.$transaction([
      this.prisma.subscription.updateMany({
        where: { status: "TRIALING", trialEndsAt: { lt: now } },
        data: { status: "EXPIRED" },
      }),
      this.prisma.subscription.updateMany({
        where: { status: "PAST_DUE", gracePeriodEndsAt: { lt: now } },
        data: { status: "EXPIRED" },
      }),
      this.prisma.subscription.updateMany({
        where: { status: "CANCEL_AT_PERIOD_END", currentPeriodEnd: { lt: now } },
        data: { status: "CANCELED" },
      }),
    ]);

    if (trials.count + grace.count + cancels.count > 0) {
      this.logger.info(
        {
          trialsExpired: trials.count,
          graceExpired: grace.count,
          cancelCompleted: cancels.count,
        },
        "billing_lifecycle_tick_applied",
      );
    }

    return {
      trialsExpired: trials.count,
      graceExpired: grace.count,
      cancelCompleted: cancels.count,
    };
  }
}
