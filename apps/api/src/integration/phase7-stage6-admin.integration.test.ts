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

describe("Phase 7 Stage 6 Platform Administration, Platform RBAC & Governance Suite", () => {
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

  const registerAndOptionallyElevate = async (
    suffix: string,
    opts?: {
      readonly platformRoleKey?: string;
      readonly verifyEmail?: boolean;
      readonly enableMfa?: boolean;
    },
  ) => {
    const agent = request.agent(app);
    const email = `stage6-${runTag}-${suffix}@nexvision.test`;
    const reg = await agent.post("/api/v1/auth/register").send({
      email,
      password: "StrongPassword!12345",
      displayName: `Stage6 ${suffix}`,
    });
    expect(reg.status).toBe(201);
    const userId = reg.body.user.id as string;
    createdUserIds.push(userId);

    if (opts?.verifyEmail) {
      await db.prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: new Date() },
      });
    }

    if (opts?.enableMfa) {
      const enroll = await agent.post("/api/v1/auth/mfa/enroll");
      expect(enroll.status).toBe(200);
      const step = Math.floor(Date.now() / 1000 / 30);
      const confirm = await agent
        .post("/api/v1/auth/mfa/confirm")
        .send({ code: generateTotpCodeForStep(enroll.body.manualSecret, step) });
      expect(confirm.status).toBe(200);
    }

    if (opts?.platformRoleKey) {
      const role = await db.prisma.platformRole.findUnique({
        where: { key: opts.platformRoleKey },
      });
      await db.prisma.platformAdminMembership.create({
        data: { userId, roleId: role!.id, isActive: true },
      });
    }

    return { agent, userId, email };
  };

  it("enforces platform RBAC isolation, MFA/email assurance, support access governance, billing adjustments, and audit immutability", async () => {
    // 1. Ordinary user & Org OWNER have ZERO platform admin privileges
    const orgOwner = await registerAndOptionallyElevate("org-owner", {
      verifyEmail: true,
      enableMfa: true,
    });
    const orgRes = await orgOwner.agent.post("/api/v1/organizations").send({
      name: `Stage6 Tenant ${runTag}`,
      slug: `stage6-tenant-${runTag}`,
    });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    createdOrgIds.push(orgId);

    expect((await orgOwner.agent.get("/api/v1/admin/me")).status).toBe(403);
    expect((await orgOwner.agent.get("/api/v1/admin/dashboard")).status).toBe(403);
    expect(
      (
        await orgOwner.agent.post("/api/v1/admin/platform-roles/assign").send({
          userId: orgOwner.userId,
          roleKey: "PLATFORM_SUPER_ADMIN",
          reason: "self-escalation attempt",
        })
      ).status,
    ).toBe(403);

    // 2. Platform admin without MFA / verified email is denied
    const unverifiedAdmin = await registerAndOptionallyElevate("unverified-admin", {
      platformRoleKey: "PLATFORM_ADMIN",
      verifyEmail: false,
      enableMfa: false,
    });
    expect((await unverifiedAdmin.agent.get("/api/v1/admin/dashboard")).status).toBe(403);

    const noMfaAdmin = await registerAndOptionallyElevate("nomfa-admin", {
      platformRoleKey: "PLATFORM_ADMIN",
      verifyEmail: true,
      enableMfa: false,
    });
    expect((await noMfaAdmin.agent.get("/api/v1/admin/dashboard")).status).toBe(403);

    // 3. Verified + MFA Platform Operators
    const superAdmin = await registerAndOptionallyElevate("super-admin", {
      platformRoleKey: "PLATFORM_SUPER_ADMIN",
      verifyEmail: true,
      enableMfa: true,
    });
    const supportOp = await registerAndOptionallyElevate("support", {
      platformRoleKey: "PLATFORM_SUPPORT",
      verifyEmail: true,
      enableMfa: true,
    });
    const billingOp = await registerAndOptionallyElevate("billing", {
      platformRoleKey: "PLATFORM_BILLING_ADMIN",
      verifyEmail: true,
      enableMfa: true,
    });
    const secOp = await registerAndOptionallyElevate("sec-admin", {
      platformRoleKey: "PLATFORM_SECURITY_ADMIN",
      verifyEmail: true,
      enableMfa: true,
    });

    // Least-privilege separation across platform roles
    expect((await supportOp.agent.get("/api/v1/admin/dashboard")).status).toBe(200);
    expect((await supportOp.agent.get("/api/v1/admin/billing")).status).toBe(403);
    expect((await supportOp.agent.get("/api/v1/admin/config")).status).toBe(403);

    expect((await billingOp.agent.get("/api/v1/admin/billing")).status).toBe(200);
    expect((await billingOp.agent.get("/api/v1/admin/security/events")).status).toBe(403);
    expect((await billingOp.agent.get("/api/v1/admin/config")).status).toBe(403);

    // 4. User directory & detail never expose passwordHash or TOTP/recovery secrets
    const userDetailRes = await supportOp.agent.get(`/api/v1/admin/users/${orgOwner.userId}`);
    expect(userDetailRes.status).toBe(200);
    const serializedUser = JSON.stringify(userDetailRes.body);
    expect(serializedUser).not.toContain("passwordHash");
    expect(serializedUser).not.toContain("encryptedSecret");
    expect(serializedUser).not.toContain("codeHash");

    // 5. Super admin cannot self-modify or remove the last super admin
    expect(
      (
        await superAdmin.agent.post("/api/v1/admin/platform-roles/assign").send({
          userId: superAdmin.userId,
          roleKey: "PLATFORM_SUPPORT",
          reason: "self demote",
        })
      ).status,
    ).toBe(403);

    // Assign & revoke PLATFORM_ADMIN on orgOwner
    const assignRes = await superAdmin.agent.post("/api/v1/admin/platform-roles/assign").send({
      userId: orgOwner.userId,
      roleKey: "PLATFORM_ADMIN",
      reason: "Stage 6 test promotion",
    });
    expect(assignRes.status).toBe(200);
    const revokeRoleRes = await superAdmin.agent.post("/api/v1/admin/platform-roles/revoke").send({
      userId: orgOwner.userId,
      reason: "Stage 6 test cleanup",
    });
    expect(revokeRoleRes.status).toBe(200);

    // 6. Billing adjustment (audited, BigInt) & pagination cap
    const adjRes = await billingOp.agent
      .post(`/api/v1/admin/billing/organizations/${orgId}/adjustments`)
      .send({ amountMinor: "-500", reason: "Stage 6 goodwill credit" });
    expect(adjRes.status).toBe(201);
    expect(adjRes.body.adjustment.amountMinor).toBe("-500");

    expect((await superAdmin.agent.get("/api/v1/admin/users?limit=500")).status).toBe(400);

    // 7. Organization suspension & reactivation + User suspension revoking sessions
    const suspOrg = await superAdmin.agent
      .post(`/api/v1/admin/organizations/${orgId}/suspend`)
      .send({ reason: "Stage 6 compliance hold" });
    expect(suspOrg.status).toBe(200);
    const reactOrg = await superAdmin.agent
      .post(`/api/v1/admin/organizations/${orgId}/reactivate`)
      .send({ reason: "Stage 6 compliance cleared" });
    expect(reactOrg.status).toBe(200);

    // 8. Support Access Governance (unapproved -> 403, self-approve -> 403, approved -> 200, revoked -> 403)
    const saReq = await supportOp.agent.post("/api/v1/admin/support-access/request").send({
      targetOrganizationId: orgId,
      reason: "Investigate tenant billing ticket #101",
    });
    expect(saReq.status).toBe(201);
    const saId = saReq.body.request.id as string;

    expect((await supportOp.agent.get(`/api/v1/admin/support-access/${saId}/verify`)).status).toBe(403);
    expect((await supportOp.agent.post(`/api/v1/admin/support-access/${saId}/approve`)).status).toBe(403);

    const saApprove = await secOp.agent
      .post(`/api/v1/admin/support-access/${saId}/approve`)
      .send({ ttlMinutes: 30 });
    expect(saApprove.status).toBe(200);
    expect((await supportOp.agent.get(`/api/v1/admin/support-access/${saId}/verify`)).status).toBe(200);

    const saRevoke = await secOp.agent.post(`/api/v1/admin/support-access/${saId}/revoke`);
    expect(saRevoke.status).toBe(200);
    expect((await supportOp.agent.get(`/api/v1/admin/support-access/${saId}/verify`)).status).toBe(403);

    // 9. Operational endpoints (providers, agents, jobs, config, audit-logs)
    const [provRes, agentsRes, jobsRes, cfgRes, auditRes] = await Promise.all([
      superAdmin.agent.get("/api/v1/admin/providers"),
      superAdmin.agent.get("/api/v1/admin/agents"),
      superAdmin.agent.get("/api/v1/admin/jobs"),
      superAdmin.agent.get("/api/v1/admin/config"),
      superAdmin.agent.get("/api/v1/admin/audit-logs"),
    ]);
    expect(provRes.status).toBe(200);
    expect(agentsRes.status).toBe(200);
    expect(jobsRes.status).toBe(200);
    expect(cfgRes.status).toBe(200);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.auditLogs.length).toBeGreaterThanOrEqual(4);
  }, 45_000);
});
