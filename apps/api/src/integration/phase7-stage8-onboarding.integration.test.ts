import "dotenv/config";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import { generateTotpCodeForStep } from "../auth/securityPrimitives.js";

describe("Phase 7 Stage 8 Enterprise Onboarding, Activation & Funnel Analytics Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    await ensureBaselineSeedData(db.prisma);
    redis = createRedisClient(config.redisUrl, logger);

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
    await closeRuntime?.();
    await redis?.quit();
    await db?.close();
  });

  it("enforces server-validated onboarding lifecycle, resume, org/workspace RBAC, encrypted provider setup, first-interaction gate, and admin analytics", async () => {
    // 1. Unauthenticated request rejected
    expect((await request(app).get("/api/v1/onboarding/status")).status).toBe(401);

    // 2. Register User A and concurrently start onboarding idempotently
    const agentA = request.agent(app);
    const emailA = `stage8-user-a-${runTag}@nexvision.test`;
    const passwordA = "StrongPassword!12345";
    const regA = await agentA.post("/api/v1/auth/register").send({
      email: emailA,
      password: passwordA,
      displayName: "Stage8 Founder",
    });
    expect(regA.status).toBe(201);
    const userAId = regA.body.user.id as string;
    createdUserIds.push(userAId);

    const [start1, start2] = await Promise.all([
      agentA.post("/api/v1/onboarding/start").send({ journeyType: "TEAM" }),
      agentA.post("/api/v1/onboarding/start").send({ journeyType: "TEAM" }),
    ]);
    expect(start1.status).toBe(200);
    expect(start2.status).toBe(200);
    expect(start1.body.progress.journeyType).toBe("TEAM");
    expect(start1.body.progress.status).toBe("IN_PROGRESS");

    const progressCount = await db.prisma.userOnboardingProgress.count({
      where: { userId: userAId },
    });
    expect(progressCount).toBe(1);

    // 3. Mandatory steps cannot be skipped (403) or completed without domain state (409)
    expect((await agentA.post("/api/v1/onboarding/steps/account_security/skip")).status).toBe(403);
    expect((await agentA.post("/api/v1/onboarding/steps/account_security/complete")).status).toBe(
      409,
    );
    expect((await agentA.post("/api/v1/onboarding/steps/first_interaction/skip")).status).toBe(403);
    expect((await agentA.post("/api/v1/onboarding/first-interaction/complete")).status).toBe(409);

    // 4. Verify email, complete account_security, logout & login to verify persistence/resume
    await db.prisma.user.update({ where: { id: userAId }, data: { emailVerifiedAt: new Date() } });
    const secComplete = await agentA.post("/api/v1/onboarding/steps/account_security/complete");
    expect(secComplete.status).toBe(200);
    expect(secComplete.body.progress.completedSteps).toContain("account_security");

    await agentA.post("/api/v1/auth/logout");
    const loginA = await agentA.post("/api/v1/auth/login").send({
      email: emailA,
      password: passwordA,
    });
    expect(loginA.status).toBe(200);

    const resumedStatus = await agentA.get("/api/v1/onboarding/status");
    expect(resumedStatus.status).toBe(200);
    expect(resumedStatus.body.progress.completedSteps).toContain("account_security");

    // 5. Organization creation is idempotent by idempotencyKey
    const idempKey = `org-create-${runTag}`;
    const orgRes1 = await agentA.post("/api/v1/onboarding/organization").send({
      name: `Stage8 Org ${runTag}`,
      industry: "AI Infrastructure",
      companySize: "11-50",
      idempotencyKey: idempKey,
    });
    expect(orgRes1.status).toBe(201);
    const orgId = orgRes1.body.organization.id as string;
    createdOrgIds.push(orgId);

    const orgRes2 = await agentA.post("/api/v1/onboarding/organization").send({
      name: `Stage8 Org ${runTag}`,
      idempotencyKey: idempKey,
    });
    expect(orgRes2.status).toBe(200);
    expect(orgRes2.body.deduplicated).toBe(true);
    expect(orgRes2.body.organization.id).toBe(orgId);

    // Workspace creation inside org
    const wsRes = await agentA.post("/api/v1/onboarding/workspace").send({
      name: `Stage8 Engineering ${runTag}`,
      organizationId: orgId,
    });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;

    // Cross-user isolation: User B cannot create workspace in User A's org or read User A's state
    const agentB = request.agent(app);
    const regB = await agentB.post("/api/v1/auth/register").send({
      email: `stage8-user-b-${runTag}@nexvision.test`,
      password: "StrongPassword!12345",
      displayName: "Stage8 Outsider",
    });
    expect(regB.status).toBe(201);
    createdUserIds.push(regB.body.user.id as string);

    const crossWs = await agentB.post("/api/v1/onboarding/workspace").send({
      name: "Unauthorized Workspace",
      organizationId: orgId,
    });
    expect(crossWs.status).toBe(403);

    const statusB = await agentB.get("/api/v1/onboarding/status");
    expect(statusB.status).toBe(200);
    expect(statusB.body.organizations.length).toBe(0);
    expect(statusB.body.progress.completedSteps).not.toContain("account_security");

    // 6. Encrypted provider setup & honest connection test failure
    const secretApiKey = `sk-stage8-secret-${runTag}-9999`;
    const addProviderRes = await agentA.post(`/api/v1/workspaces/${workspaceId}/providers`).send({
      providerSlug: "openai",
      label: "Onboarding OpenAI",
      apiKey: secretApiKey,
    });
    expect(addProviderRes.status).toBe(201);
    expect(JSON.stringify(addProviderRes.body)).not.toContain(secretApiKey);
    const credentialId = addProviderRes.body.credential.id as string;

    const testConnRes = await agentA.post(
      `/api/v1/onboarding/workspaces/${workspaceId}/providers/${credentialId}/test`,
    );
    expect(testConnRes.status).toBe(422);
    expect(testConnRes.body.ok).toBe(false);

    // Complete workspace_setup & provider_setup (credential exists in vault)
    expect((await agentA.post("/api/v1/onboarding/steps/workspace_setup/complete")).status).toBe(
      200,
    );
    expect((await agentA.post("/api/v1/onboarding/steps/provider_setup/complete")).status).toBe(
      200,
    );

    // 7. First interaction gate requires a real COMPLETED Generation
    const conv = await db.prisma.conversation.create({
      data: {
        workspaceId,
        createdById: userAId,
        title: "Stage 8 Activation Chat",
      },
    });
    const userMsg = await db.prisma.message.create({
      data: {
        conversationId: conv.id,
        role: "USER",
        contentBlocksJson: [{ type: "text", text: "Hello NEXVISION AI" }],
        textContent: "Hello NEXVISION AI",
        sequenceNumber: 1,
      },
    });
    const assistantMsg = await db.prisma.message.create({
      data: {
        conversationId: conv.id,
        role: "ASSISTANT",
        contentBlocksJson: [{ type: "text", text: "Hello! How can I help?" }],
        textContent: "Hello! How can I help?",
        sequenceNumber: 2,
      },
    });
    await db.prisma.generation.create({
      data: {
        conversationId: conv.id,
        workspaceId,
        requestedById: userAId,
        userMessageId: userMsg.id,
        assistantMessageId: assistantMsg.id,
        idempotencyKey: `stage8-gen-${runTag}`,
        providerSlug: "openai",
        modelId: "gpt-4o-mini",
        status: "COMPLETED",
        completedAt: new Date(),
      },
    });

    const firstInt1 = await agentA.post("/api/v1/onboarding/first-interaction/complete");
    const firstInt2 = await agentA.post("/api/v1/onboarding/first-interaction/complete");
    expect(firstInt1.status).toBe(200);
    expect(firstInt2.status).toBe(200);
    expect(firstInt1.body.progress.completedSteps).toContain("first_interaction");

    const stepEventCount = await db.prisma.onboardingStepEvent.count({
      where: { userId: userAId, eventKey: "step.completed.first_interaction" },
    });
    expect(stepEventCount).toBe(1);

    const finishRes = await agentA.post("/api/v1/onboarding/complete");
    expect(finishRes.status).toBe(200);
    expect(finishRes.body.progress.status).toBe("COMPLETED");

    // 8. Admin onboarding analytics RBAC check
    expect((await agentA.get("/api/v1/admin/onboarding/analytics")).status).toBe(403);

    const adminAgent = request.agent(app);
    const adminReg = await adminAgent.post("/api/v1/auth/register").send({
      email: `stage8-admin-${runTag}@nexvision.test`,
      password: "StrongPassword!12345",
      displayName: "Stage8 Platform Admin",
    });
    expect(adminReg.status).toBe(201);
    const adminId = adminReg.body.user.id as string;
    createdUserIds.push(adminId);

    await db.prisma.user.update({ where: { id: adminId }, data: { emailVerifiedAt: new Date() } });
    const enroll = await adminAgent.post("/api/v1/auth/mfa/enroll");
    const step = Math.floor(Date.now() / 1000 / 30);
    await adminAgent
      .post("/api/v1/auth/mfa/confirm")
      .send({ code: generateTotpCodeForStep(enroll.body.manualSecret, step) });
    const superRole = await db.prisma.platformRole.findUnique({
      where: { key: "PLATFORM_SUPER_ADMIN" },
    });
    await db.prisma.platformAdminMembership.create({
      data: { userId: adminId, roleId: superRole!.id, isActive: true },
    });

    const analyticsRes = await adminAgent.get("/api/v1/admin/onboarding/analytics");
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.totalJourneys).toBeGreaterThanOrEqual(2);
    expect(analyticsRes.body.completedJourneys).toBeGreaterThanOrEqual(1);
    expect(analyticsRes.body.firstInteractionCount).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(analyticsRes.body.eventCounts)).toBe(true);
  }, 45_000);
});
