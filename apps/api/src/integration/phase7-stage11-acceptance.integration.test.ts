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

describe("Phase 7 Stage 11 Final Release Candidate Acceptance & Multi-Tenant Isolation Suite", () => {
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
    db = createPrismaDatabase(config.databaseUrl, {
      max: config.dbPoolMax,
      idleTimeoutMillis: config.dbPoolIdleMs,
      connectionTimeoutMillis: config.dbConnectTimeoutMs,
      statementTimeoutMs: config.dbStatementTimeoutMs,
      logger,
    });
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

  it("executes complete Stage 11B end-to-end customer journey and Stage 11C two-organization tenant isolation matrix", async () => {
    // --- ORG ALPHA OWNER: Register, verify email, login, MFA ---
    const alphaAgent = request.agent(app);
    const alphaEmail = `stage11-alpha-${runTag}@nexvision.test`;
    const password = "StrongPassword!12345";
    const regAlpha = await alphaAgent.post("/api/v1/auth/register").send({
      email: alphaEmail,
      password,
      displayName: "Stage11 Alpha Owner",
    });
    expect(regAlpha.status).toBe(201);
    const alphaUserId = regAlpha.body.user.id as string;
    createdUserIds.push(alphaUserId);

    await db.prisma.user.update({ where: { id: alphaUserId }, data: { emailVerifiedAt: new Date() } });
    const enroll = await alphaAgent.post("/api/v1/auth/mfa/enroll");
    expect(enroll.status).toBe(200);
    const step = Math.floor(Date.now() / 1000 / 30);
    const confirm = await alphaAgent
      .post("/api/v1/auth/mfa/confirm")
      .send({ code: generateTotpCodeForStep(enroll.body.manualSecret, step) });
    expect(confirm.status).toBe(200);

    // Logout & re-login with MFA
    await alphaAgent.post("/api/v1/auth/logout");
    const loginAlpha = await alphaAgent.post("/api/v1/auth/login").send({ email: alphaEmail, password });
    expect(loginAlpha.status).toBe(200);
    if (loginAlpha.body.mfaRequired) {
      const mfaVerify = await alphaAgent.post("/api/v1/auth/mfa/verify").send({
        challengeToken: loginAlpha.body.challengeToken,
        code: generateTotpCodeForStep(enroll.body.manualSecret, step + 1),
      });
      expect(mfaVerify.status).toBe(200);
    }

    // Create Org Alpha + Workspace Alpha + Review Plans + Encrypted Provider
    await alphaAgent.post("/api/v1/onboarding/start").send({ journeyType: "ENTERPRISE" });
    const orgAlphaRes = await alphaAgent.post("/api/v1/onboarding/organization").send({
      name: `Stage11 Org Alpha ${runTag}`,
      idempotencyKey: `s11-alpha-${runTag}`,
    });
    expect(orgAlphaRes.status).toBe(201);
    const orgAlphaId = orgAlphaRes.body.organization.id as string;
    createdOrgIds.push(orgAlphaId);

    const wsAlphaRes = await alphaAgent.post("/api/v1/onboarding/workspace").send({
      name: `Stage11 Workspace Alpha ${runTag}`,
      organizationId: orgAlphaId,
    });
    expect(wsAlphaRes.status).toBe(201);
    const wsAlphaId = wsAlphaRes.body.workspace.id as string;

    expect((await alphaAgent.get("/api/v1/onboarding/plans")).status).toBe(200);

    const credAlpha = await alphaAgent.post(`/api/v1/workspaces/${wsAlphaId}/providers`).send({
      providerSlug: "openai",
      label: "Alpha OpenAI",
      apiKey: `sk-stage11-alpha-${runTag}`,
    });
    expect(credAlpha.status).toBe(201);

    // Conversation + Project + Document + Agent Profiles + Workflow
    const convAlpha = await alphaAgent
      .post(`/api/v1/workspaces/${wsAlphaId}/conversations`)
      .send({ title: "Stage 11 Alpha Chat" });
    expect(convAlpha.status).toBe(201);
    const convAlphaId = convAlpha.body.conversation.id as string;
    expect((await alphaAgent.get(`/api/v1/conversations/${convAlphaId}`)).status).toBe(200);

    const projAlpha = await alphaAgent
      .post(`/api/v1/workspaces/${wsAlphaId}/projects`)
      .send({ name: `Alpha Project ${runTag}` });
    expect(projAlpha.status).toBe(201);
    const projAlphaId = projAlpha.body.project.id as string;

    const docUpload = await alphaAgent
      .post(`/api/v1/workspaces/${wsAlphaId}/documents`)
      .field("projectId", projAlphaId)
      .attach("file", Buffer.from("NEXVISION AI enterprise resilience verification document."), {
        filename: "stage11-alpha.txt",
        contentType: "text/plain",
      });
    expect([201, 202]).toContain(docUpload.status);

    expect((await alphaAgent.get(`/api/v1/agent-profiles?workspaceId=${wsAlphaId}`)).status).toBe(200);
    expect((await alphaAgent.get(`/api/v1/workspaces/${wsAlphaId}/usage/summary`)).status).toBe(200);
    expect((await alphaAgent.get(`/api/v1/organizations/${orgAlphaId}/billing/summary`)).status).toBe(200);
    expect((await alphaAgent.get("/api/v1/auth/security/events")).status).toBe(200);

    // Invite teammate & accept invitation -> verify MEMBER cannot mutate org billing/settings
    const teammateEmail = `stage11-member-${runTag}@nexvision.test`;
    const inviteRes = await alphaAgent
      .post(`/api/v1/organizations/${orgAlphaId}/invitations`)
      .send({ email: teammateEmail, roleKey: "MEMBER" });
    expect(inviteRes.status).toBe(201);
    const inviteToken = inviteRes.body.rawToken as string;

    const memberAgent = request.agent(app);
    const regMember = await memberAgent.post("/api/v1/auth/register").send({
      email: teammateEmail,
      password,
      displayName: "Stage11 Teammate",
    });
    expect(regMember.status).toBe(201);
    createdUserIds.push(regMember.body.user.id as string);
    await db.prisma.user.update({
      where: { id: regMember.body.user.id as string },
      data: { emailVerifiedAt: new Date() },
    });

    const acceptRes = await memberAgent.post(`/api/v1/invitations/${inviteToken}/accept`);
    expect(acceptRes.status).toBe(200);
    expect(
      (await memberAgent.post(`/api/v1/organizations/${orgAlphaId}/invitations`).send({
        email: `escalate-${runTag}@nexvision.test`,
        roleKey: "ADMIN",
      })).status,
    ).toBe(403);

    // --- ORG BETA ISOLATED TENANT: Cross-org isolation matrix ---
    const betaAgent = request.agent(app);
    const regBeta = await betaAgent.post("/api/v1/auth/register").send({
      email: `stage11-beta-${runTag}@nexvision.test`,
      password,
      displayName: "Stage11 Beta Owner",
    });
    expect(regBeta.status).toBe(201);
    createdUserIds.push(regBeta.body.user.id as string);

    const orgBetaRes = await betaAgent.post("/api/v1/onboarding/organization").send({
      name: `Stage11 Org Beta ${runTag}`,
      idempotencyKey: `s11-beta-${runTag}`,
    });
    expect(orgBetaRes.status).toBe(201);
    createdOrgIds.push(orgBetaRes.body.organization.id as string);

    // Cross-organization access matrix (every call MUST return 403)
    expect((await betaAgent.get(`/api/v1/workspaces/${wsAlphaId}/conversations`)).status).toBe(403);
    expect((await betaAgent.get(`/api/v1/conversations/${convAlphaId}`)).status).toBe(403);
    expect(
      (await betaAgent.get(`/api/v1/workspaces/${wsAlphaId}/documents?projectId=${projAlphaId}`))
        .status,
    ).toBe(403);
    expect((await betaAgent.get(`/api/v1/workspaces/${wsAlphaId}/usage/summary`)).status).toBe(403);
    expect((await betaAgent.get(`/api/v1/organizations/${orgAlphaId}/usage`)).status).toBe(403);
    expect((await betaAgent.get(`/api/v1/organizations/${orgAlphaId}/billing/summary`)).status).toBe(403);
    expect((await betaAgent.get(`/api/v1/organizations/${orgAlphaId}/invitations`)).status).toBe(403);

    // Platform Admin Separation: Org Alpha OWNER cannot access Platform Admin Console
    expect((await alphaAgent.get("/api/v1/admin/dashboard")).status).toBe(403);

    // Grant PLATFORM_SUPER_ADMIN and verify Platform Admin Audit & Observability
    const superRole = await db.prisma.platformRole.findUnique({
      where: { key: "PLATFORM_SUPER_ADMIN" },
    });
    await db.prisma.platformAdminMembership.create({
      data: { userId: alphaUserId, roleId: superRole!.id, isActive: true },
    });
    expect((await alphaAgent.get("/api/v1/admin/audit-logs?limit=10")).status).toBe(200);
    expect((await alphaAgent.get("/api/v1/admin/observability/overview")).status).toBe(200);
  }, 45_000);
});
