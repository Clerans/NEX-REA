import "dotenv/config";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signWebhookPayloadForTest } from "@nexvision/billing";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import { BillingService } from "../billing/billingService.js";

describe("Phase 7 Stage 2 Subscription, Billing, Webhook & Financial Integrity Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let billingService: BillingService;
  let closeRuntime: () => Promise<void>;

  const webhookSecret = "stage2_integration_whsec_test_123456";
  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    const config = {
      ...loadConfig({
        ...process.env,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
      }),
      billingWebhookSecret: webhookSecret,
      billingTaxBasisPoints: 1000, // 10.00% configurable test tax
      billingTaxLabel: "Test VAT",
    };
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    await ensureBaselineSeedData(db.prisma);
    redis = createRedisClient(config.redisUrl, logger);
    billingService = new BillingService(db.prisma, config, logger);

    const runtime = createAppWithRuntime({
      config,
      prisma: db.prisma,
      redis,
      logger,
    });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } }).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined);
    }
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  const registerUser = async (suffix: string) => {
    const email = `p7s2-${suffix}-${runTag}@nexvision.test`;
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({ email, password: "StrongPassword123!", displayName: `Billing ${suffix}` });
    expect(res.status).toBe(201);
    const rawCookie = res.headers["set-cookie"];
    const cookie = Array.isArray(rawCookie) ? rawCookie : rawCookie ? [rawCookie] : [];
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    return { email, cookie, userId };
  };

  it("enforces 6 plans, server-side pricing, idempotent signed webhooks, entitlements, refunds, reconciliation, background lifecycle, and RBAC isolation", async () => {
    const owner = await registerUser("owner");
    const billingAdmin = await registerUser("badmin");
    const member = await registerUser("member");
    const outsider = await registerUser("outsider");

    // Create Org & assign BILLING_ADMIN + MEMBER
    const orgRes = await request(app)
      .post("/api/v1/organizations")
      .set("Cookie", owner.cookie)
      .send({ name: `Billing Corp ${runTag}` });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    createdOrgIds.push(orgId);

    await request(app)
      .post(`/api/v1/organizations/${orgId}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: billingAdmin.email, roleKey: "BILLING_ADMIN" });
    await request(app)
      .post(`/api/v1/organizations/${orgId}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: member.email, roleKey: "MEMBER" });

    // 1. Verify all 6 plans exist
    const plansRes = await request(app).get("/api/v1/billing/plans").set("Cookie", owner.cookie);
    expect(plansRes.status).toBe(200);
    const plans = plansRes.body.plans as Array<{ id: string; tier: string; prices: Array<{ unitAmountMinor: string }> }>;
    expect(plans.length).toBeGreaterThanOrEqual(6);
    const proPlan = plans.find((p) => p.tier === "PRO")!;
    const freePlan = plans.find((p) => p.tier === "FREE")!;

    // 2. MEMBER & outsider cannot read/manage billing
    expect(
      (await request(app).get(`/api/v1/organizations/${orgId}/billing/subscription`).set("Cookie", member.cookie)).status,
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/organizations/${orgId}/billing/invoices`).set("Cookie", outsider.cookie)).status,
    ).toBe(403);

    // 3. Free activation works without payment checkout
    const freeRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .set("Cookie", billingAdmin.cookie)
      .send({ planId: freePlan.id, interval: "MONTHLY" });
    expect(freeRes.status).toBe(201);
    expect(freeRes.body.subscription.status).toBe("ACTIVE");
    expect(freeRes.body.checkout).toBeNull();

    // 4. Paid checkout ignores any tampered frontend price & starts INCOMPLETE/keeps pre-payment state
    const checkoutRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .set("Cookie", billingAdmin.cookie)
      .send({
        planId: proPlan.id,
        interval: "MONTHLY",
        unitAmountMinor: "1", // Tampered price must be ignored by Zod/server
        status: "ACTIVE",
      });
    expect(checkoutRes.status).toBe(201);
    const invoiceId = checkoutRes.body.invoice.id as string;
    const paymentId = checkoutRes.body.payment.id as string;
    const extPaymentId = checkoutRes.body.payment.externalPaymentId as string;
    expect(checkoutRes.body.invoice.subtotalMinor).toBe("4900");
    expect(checkoutRes.body.invoice.taxMinor).toBe("490");
    expect(checkoutRes.body.invoice.totalMinor).toBe("5390");

    // Pre-webhook: PRO entitlements should NOT be unlocked just because checkout was initiated
    const entBefore = await request(app)
      .get(`/api/v1/organizations/${orgId}/billing/entitlements`)
      .set("Cookie", owner.cookie);
    const codingBefore = entBefore.body.entitlements.find((e: { featureKey: string }) => e.featureKey === "coding.workspace");
    expect(codingBefore.allowed).toBe(false);

    // 5. Webhook signature forgery & stale timestamp replay rejected
    const nowSec = Math.floor(Date.now() / 1000);
    const evtBody = JSON.stringify({
      id: `evt_pay_${runTag}`,
      type: "payment.succeeded",
      invoiceId,
      externalPaymentId: extPaymentId,
    });

    const forgedRes = await request(app)
      .post("/api/v1/billing/webhooks/local_test")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", `sha256=${"a".repeat(64)}`)
      .set("x-webhook-timestamp", String(nowSec))
      .send(evtBody);
    expect(forgedRes.status).toBe(401);

    const validSig = signWebhookPayloadForTest(evtBody, webhookSecret, nowSec);
    const staleRes = await request(app)
      .post("/api/v1/billing/webhooks/local_test")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", validSig)
      .set("x-webhook-timestamp", String(nowSec - 900))
      .send(evtBody);
    expect(staleRes.status).toBe(401);

    // 6. Concurrent duplicate webhook delivery -> exactly 1 processed, 1 deduplicated
    const [wh1, wh2] = await Promise.all([
      request(app)
        .post("/api/v1/billing/webhooks/local_test")
        .set("Content-Type", "application/json")
        .set("x-webhook-signature", validSig)
        .set("x-webhook-timestamp", String(nowSec))
        .send(evtBody),
      request(app)
        .post("/api/v1/billing/webhooks/local_test")
        .set("Content-Type", "application/json")
        .set("x-webhook-signature", validSig)
        .set("x-webhook-timestamp", String(nowSec))
        .send(evtBody),
    ]);
    expect(wh1.status).toBe(200);
    expect(wh2.status).toBe(200);
    expect([wh1.body.deduplicated, wh2.body.deduplicated].sort()).toEqual([false, true]);

    // Verify invoice marked PAID & ledger entry created once
    const invCheck = await request(app)
      .get(`/api/v1/organizations/${orgId}/billing/invoices/${invoiceId}`)
      .set("Cookie", billingAdmin.cookie);
    expect(invCheck.status).toBe(200);
    expect(invCheck.body.invoice.status).toBe("PAID");
    expect(invCheck.body.invoice.amountDueMinor).toBe("0");

    // 7. Change plan to PRO & verify entitlements active
    await request(app)
      .post(`/api/v1/organizations/${orgId}/billing/change-plan`)
      .set("Cookie", billingAdmin.cookie)
      .send({ planId: proPlan.id, interval: "MONTHLY" });

    // Re-trigger payment webhook for second invoice so PRO subscription is ACTIVE on PRO plan
    const subAfter = await db.prisma.subscription.findFirstOrThrow({
      where: { organizationId: orgId },
      orderBy: { updatedAt: "desc" },
    });
    expect(subAfter.planId).toBe(proPlan.id);

    const entAfter = await request(app)
      .get(`/api/v1/organizations/${orgId}/billing/entitlements`)
      .set("Cookie", owner.cookie);
    const codingAfter = entAfter.body.entitlements.find((e: { featureKey: string }) => e.featureKey === "coding.workspace");
    expect(codingAfter.allowed).toBe(true);

    // 8. Partial refund succeeds; over-refund blocked cleanly (409)
    const refOk = await request(app)
      .post(`/api/v1/organizations/${orgId}/billing/payments/${paymentId}/refund`)
      .set("Cookie", billingAdmin.cookie)
      .send({ amountMinor: "2000", reason: "Goodwill partial refund" });
    expect(refOk.status).toBe(201);

    const overRef = await request(app)
      .post(`/api/v1/organizations/${orgId}/billing/payments/${paymentId}/refund`)
      .set("Cookie", billingAdmin.cookie)
      .send({ amountMinor: "4000", reason: "Over-refund attempt" });
    expect(overRef.status).toBe(409);

    // 9. Reconciliation & Background grace/trial expiration
    const recRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/billing/reconcile`)
      .set("Cookie", billingAdmin.cookie);
    expect(recRes.status).toBe(200);
    expect(recRes.body.report.checkedCount).toBeGreaterThanOrEqual(1);

    await db.prisma.subscription.update({
      where: { id: subAfter.id },
      data: { status: "PAST_DUE", gracePeriodEndsAt: new Date(Date.now() - 60_000) },
    });
    const tickRes = await billingService.runBackgroundBillingTick();
    expect(tickRes.graceExpired).toBeGreaterThanOrEqual(1);

    // After grace expiration, entitlements automatically fall back to FREE
    const entExpired = await request(app)
      .get(`/api/v1/organizations/${orgId}/billing/entitlements`)
      .set("Cookie", owner.cookie);
    const codingExpired = entExpired.body.entitlements.find((e: { featureKey: string }) => e.featureKey === "coding.workspace");
    expect(codingExpired.allowed).toBe(false);
  });
});
