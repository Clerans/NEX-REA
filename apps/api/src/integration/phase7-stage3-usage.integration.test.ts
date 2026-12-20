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
import { UsageQuotaService } from "../usage/usageQuotaService.js";
import { PrismaMeteringRepository } from "../conversations/prismaMeteringRepository.js";

describe("Phase 7 Stage 3 Unified Usage Metering, Quota & Attribution Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let billingService: BillingService;
  let usageQuotaService: UsageQuotaService;
  let meteringRepo: PrismaMeteringRepository;
  let closeRuntime: () => Promise<void>;

  const webhookSecret = "stage3_integration_whsec_test_123456";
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
      enableBrowserResearch: true,
    };
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    await ensureBaselineSeedData(db.prisma);
    redis = createRedisClient(config.redisUrl, logger);
    billingService = new BillingService(db.prisma, config, logger);
    usageQuotaService = new UsageQuotaService(db.prisma, billingService, logger);
    meteringRepo = new PrismaMeteringRepository(db.prisma, usageQuotaService);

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
      await db.prisma.organization
        .deleteMany({ where: { id: { in: createdOrgIds } } })
        .catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user
        .deleteMany({ where: { id: { in: createdUserIds } } })
        .catch(() => undefined);
    }
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  const registerUser = async (suffix: string) => {
    const agent = request.agent(app);
    const email = `stage3-${runTag}-${suffix}@nexvision.test`;
    const res = await agent.post("/api/v1/auth/register").send({
      email,
      password: "StrongPassword!12345",
      displayName: `Stage3 ${suffix}`,
    });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return { agent, userId: res.body.user.id as string, email };
  };

  it("enforces idempotent AI token metering, parent/child non-double-counting, quota locks, adjustments, reconciliation, and tenant isolation", async () => {
    const owner = await registerUser("owner");
    const outsider = await registerUser("outsider");

    // 1. Create Organization (starts on FREE plan) and Workspace
    const orgRes = await owner.agent.post("/api/v1/organizations").send({
      name: `Stage3 Org ${runTag}`,
      slug: `stage3-org-${runTag}`,
    });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    createdOrgIds.push(orgId);

    const wsRes = await owner.agent.post("/api/v1/workspaces").send({
      type: "ORGANIZATION",
      organizationId: orgId,
      name: `Stage3 WS ${runTag}`,
    });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;

    // 2. AI Token Metering + Idempotent Replay Deduplication
    const genId = randomUUID();
    const conv = await db.prisma.conversation.create({
      data: {
        workspaceId,
        createdById: owner.userId,
        title: "Stage 3 Metering Test",
      },
    });

    const billingInsert = {
      userId: owner.userId,
      workspaceId,
      organizationId: orgId,
      conversationId: conv.id,
      generationId: genId,
      providerSlug: "openai",
      modelId: "gpt-4.1",
      inputTokens: 1_000,
      outputTokens: 500,
      cachedTokens: 200,
      reasoningTokens: 0,
      providerCostPicoUsd: null,
      estimatedCostPicoUsd: 0n,
      currency: "USD",
      billingMetadata: { source: "stage3-test" },
    };

    await meteringRepo.recordBillingUsageAndRollup(billingInsert);
    await meteringRepo.recordBillingUsageAndRollup(billingInsert); // Replay must deduplicate

    const aiEvents = await db.prisma.usageEvent.findMany({
      where: { organizationId: orgId, idempotencyKey: `ai:gen:${genId}` },
    });
    expect(aiEvents).toHaveLength(1);
    expect(aiEvents[0]!.quantity).toBe(1500n);
    // 800 * 2_000_000 + 200 * 500_000 + 500 * 8_000_000 = 1_600_000_000 + 100_000_000 + 4_000_000_000 = 5_700_000_000 pico-USD
    expect(aiEvents[0]!.estimatedCostPicoUsd).toBe(5_700_000_000n);

    // 3. FREE plan blocks browser.research and workflows.execute BEFORE execution (403 entitlement denial)
    const freeResearchRes = await owner.agent.post("/api/v1/research").send({
      workspaceId,
      query: "blocked on free plan",
      seedUrls: ["https://example.com"],
    });
    expect(freeResearchRes.status).toBe(403);

    const wfCreateRes = await owner.agent.post("/api/v1/workflows").send({
      workspaceId,
      name: "Stage3 Test Workflow",
      nodes: [
        { key: "start", type: "TRIGGER_MANUAL", label: "Start", config: {} },
        { key: "out", type: "OUTPUT_TEXT", label: "Done", config: {} },
      ],
      edges: [{ id: "e1", source: "start", target: "out" }],
    });
    expect(wfCreateRes.status).toBe(201);
    const workflowId = wfCreateRes.body.workflow.id as string;

    const wfPubRes = await owner.agent.post(`/api/v1/workflows/${workflowId}/publish`);
    expect(wfPubRes.status).toBe(200);

    const freeWfRunRes = await owner.agent
      .post(`/api/v1/workflows/${workflowId}/run`)
      .send({ input: {} });
    expect(freeWfRunRes.status).toBe(403);

    // 4. Concurrent storage quota reservation overspend prevention (FREE plan limit = 50 MiB)
    const concurrentResvs = await Promise.allSettled([
      usageQuotaService.reserveQuota({
        organizationId: orgId,
        workspaceId,
        userId: owner.userId,
        resourceType: "DOCUMENT_STORAGE",
        unit: "BYTE",
        requestedQuantity: 20_000_000n,
        idempotencyKey: `conc-1-${runTag}`,
      }),
      usageQuotaService.reserveQuota({
        organizationId: orgId,
        workspaceId,
        userId: owner.userId,
        resourceType: "DOCUMENT_STORAGE",
        unit: "BYTE",
        requestedQuantity: 20_000_000n,
        idempotencyKey: `conc-2-${runTag}`,
      }),
      usageQuotaService.reserveQuota({
        organizationId: orgId,
        workspaceId,
        userId: owner.userId,
        resourceType: "DOCUMENT_STORAGE",
        unit: "BYTE",
        requestedQuantity: 20_000_000n,
        idempotencyKey: `conc-3-${runTag}`,
      }),
    ]);
    const fulfilled = concurrentResvs.filter((r) => r.status === "fulfilled");
    const rejected = concurrentResvs.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(1);

    // Release both reservations and verify capacity is freed
    for (const r of fulfilled) {
      await usageQuotaService.releaseQuota(r.value.reservationId);
    }

    // Test TTL reservation expiration
    const expResv = await usageQuotaService.reserveQuota({
      organizationId: orgId,
      workspaceId,
      userId: owner.userId,
      resourceType: "DOCUMENT_STORAGE",
      unit: "BYTE",
      requestedQuantity: 1024n,
      idempotencyKey: `exp-${runTag}`,
      ttlMs: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const expiredCount = await usageQuotaService.expireStaleReservations();
    expect(expiredCount).toBeGreaterThanOrEqual(1);
    const expRow = await db.prisma.usageReservation.findUnique({
      where: { id: expResv.reservationId },
    });
    expect(expRow?.status).toBe("EXPIRED");

    // 5. Document Upload + Deletion Adjustment
    const docUploadRes = await owner.agent
      .post(`/api/v1/workspaces/${workspaceId}/documents`)
      .attach("file", Buffer.from("Hello NEXVISION Stage 3 metering document!", "utf8"), {
        filename: "stage3-note.txt",
        contentType: "text/plain",
      });
    expect(docUploadRes.status).toBe(201);
    const docId = docUploadRes.body.document.id as string;

    const docDelRes = await owner.agent.delete(`/api/v1/documents/${docId}`);
    expect(docDelRes.status).toBe(204);

    const docAdj = await db.prisma.usageAdjustment.findUnique({
      where: { idempotencyKey: `doc:delete:${docId}` },
    });
    expect(docAdj).not.toBeNull();
    expect(docAdj!.quantityDelta).toBeLessThan(0n);

    // 6. Upgrade Org to PRO plan via real checkout + signed webhook -> Workflow & Multi-Agent Delegation now succeed
    const proPlan = await db.prisma.plan.findUnique({ where: { slug: "pro" } });
    expect(proPlan).not.toBeNull();
    const checkoutRes = await owner.agent
      .post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .send({ planId: proPlan!.id, interval: "MONTHLY" });
    expect(checkoutRes.status).toBe(201);
    const nowSec = Math.floor(Date.now() / 1000);
    const evtBody = JSON.stringify({
      id: `evt_stage3_${runTag}`,
      type: "payment.succeeded",
      invoiceId: checkoutRes.body.invoice.id,
      externalPaymentId: checkoutRes.body.payment.externalPaymentId,
    });
    const whRes = await request(app)
      .post("/api/v1/billing/webhooks/local_test")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", signWebhookPayloadForTest(evtBody, webhookSecret, nowSec))
      .set("x-webhook-timestamp", String(nowSec))
      .send(evtBody);
    expect(whRes.status).toBe(200);

    const proWfRunRes = await owner.agent
      .post(`/api/v1/workflows/${workflowId}/run`)
      .send({ input: { hello: "world" } });
    expect(proWfRunRes.status).toBe(201);

    // 7. Parent/Child Agent Non-Double-Counting
    const agentRunRes = await owner.agent.post("/api/v1/agent-runs").send({
      workspaceId,
      taskPrompt: "Analyze Stage 3 architecture",
      delegateToProfiles: ["research", "documentation"],
    });
    expect(agentRunRes.status).toBe(201);
    const parentRunId = agentRunRes.body.run.id as string;

    const agentEvents = await db.prisma.usageEvent.findMany({
      where: { organizationId: orgId, rootExecutionId: parentRunId },
    });
    // 1 parent summary (isBillable: false, quantity: 0) + 2 child runs (isBillable: true, quantity: 1 each)
    expect(agentEvents).toHaveLength(3);
    const billableAgentEvents = agentEvents.filter((e) => e.isBillable);
    const nonBillableAgentEvents = agentEvents.filter((e) => !e.isBillable);
    expect(billableAgentEvents).toHaveLength(2);
    expect(nonBillableAgentEvents).toHaveLength(1);
    expect(nonBillableAgentEvents[0]!.quantity).toBe(0n);

    // 8. Usage APIs & Reconciliation
    const [orgUsageRes, summaryRes, historyRes, breakdownRes, quotasRes, meUsageRes, reconcileRes] =
      await Promise.all([
        owner.agent.get(`/api/v1/organizations/${orgId}/usage`),
        owner.agent.get(`/api/v1/organizations/${orgId}/usage/summary`),
        owner.agent.get(`/api/v1/organizations/${orgId}/usage/history?limit=20&offset=0`),
        owner.agent.get(`/api/v1/organizations/${orgId}/usage/breakdown`),
        owner.agent.get(`/api/v1/organizations/${orgId}/usage/quotas`),
        owner.agent.get("/api/v1/users/me/usage"),
        owner.agent.post(`/api/v1/organizations/${orgId}/usage/reconcile`),
      ]);

    expect(orgUsageRes.status).toBe(200);
    expect(summaryRes.status).toBe(200);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.events.length).toBeGreaterThanOrEqual(4);
    expect(breakdownRes.status).toBe(200);
    expect(quotasRes.status).toBe(200);
    expect(meUsageRes.status).toBe(200);
    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.body.result.matched).toBe(true);
    expect(reconcileRes.body.result.discrepancies).toHaveLength(0);

    // 9. Cross-Tenant Isolation (Outsider denied with 403)
    const crossTenantChecks = await Promise.all([
      outsider.agent.get(`/api/v1/organizations/${orgId}/usage`),
      outsider.agent.get(`/api/v1/organizations/${orgId}/usage/summary`),
      outsider.agent.get(`/api/v1/organizations/${orgId}/usage/history`),
      outsider.agent.get(`/api/v1/organizations/${orgId}/usage/breakdown`),
      outsider.agent.get(`/api/v1/organizations/${orgId}/usage/quotas`),
      outsider.agent.post(`/api/v1/organizations/${orgId}/usage/reconcile`),
    ]);
    for (const r of crossTenantChecks) {
      expect(r.status).toBe(403);
    }

    // 10. Concurrent Ingestion Throughput Benchmark (25 unique + 5 duplicate replays)
    const period = await usageQuotaService.resolveBillingPeriod(orgId);
    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: 30 }, (_, idx) => {
        const keyIndex = idx % 25;
        return usageQuotaService.recordUsageEvent({
          organizationId: orgId,
          workspaceId,
          userId: owner.userId,
          actorType: "SYSTEM",
          operationId: `bench-${runTag}-${keyIndex}`,
          idempotencyKey: `bench:${runTag}:${keyIndex}`,
          resourceType: "TOOL_EXECUTION",
          operation: "benchmark.tool",
          quantity: 1n,
          unit: "EXECUTION",
          estimatedCostPicoUsd: 0n,
          estimatedCostMinor: 0n,
          currency: "USD",
          isBillable: true,
          billingPeriodStart: period.start,
          billingPeriodEnd: period.end,
        });
      }),
    );
    const elapsedMs = performance.now() - t0;
    const benchCount = await db.prisma.usageEvent.count({
      where: { organizationId: orgId, operation: "benchmark.tool" },
    });
    expect(benchCount).toBe(25);
    expect(elapsedMs).toBeLessThan(15_000);
    console.info(
      `[STAGE3_PERF] 30 concurrent usage ingestions (25 unique + 5 duplicate replays) completed in ${elapsedMs.toFixed(1)}ms`,
    );
  }, 45_000);
});
