import "dotenv/config";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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

describe("Phase 7 Stage 10 Production Security, Startup Fail-Closed & Staging Smoke Suite", () => {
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

  it("enforces production startup fail-closed secret and HTTPS origin checks", () => {
    const baseProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://u:p@db:5432/nexvision_prod",
      REDIS_URL: "redis://:strongpass@redis:6379",
      APP_ORIGIN: "https://ai.nexvision.test",
      NEXVISION_MASTER_KEY: "a".repeat(64),
      SESSION_SECRET: "s".repeat(48),
    };

    expect(() =>
      loadConfig({
        ...baseProdEnv,
        NEXVISION_MASTER_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      }),
    ).toThrow(/NEXVISION_MASTER_KEY/);

    expect(() =>
      loadConfig({
        ...baseProdEnv,
        SESSION_SECRET: "replace-with-a-random-64-char-session-signing-secret-in-production",
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      loadConfig({
        ...baseProdEnv,
        APP_ORIGIN: "http://ai.nexvision.test",
      }),
    ).toThrow(/https:\/\//);

    const validProd = loadConfig(baseProdEnv);
    expect(validProd.nodeEnv).toBe("production");
    expect(validProd.requireWorkerHealth).toBe(true);
    expect(validProd.enableInlineWorker).toBe(false);
  });

  it("verifies security headers, fail-closed unauthenticated surfaces, and zero secrets in frontend dist bundles", async () => {
    const probe = await request(app).get("/api/v1/admin/dashboard");
    expect(probe.status).toBe(401);
    expect(probe.headers["x-powered-by"]).toBeUndefined();
    expect(probe.headers["x-content-type-options"]).toBe("nosniff");
    expect(probe.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(JSON.stringify(probe.body)).not.toContain("stack");

    const assetsDir = path.resolve(process.cwd(), "apps/web/dist/assets");
    if (fs.existsSync(assetsDir)) {
      const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
      for (const file of jsFiles) {
        const content = fs.readFileSync(path.join(assetsDir, file), "utf8");
        expect(content).not.toContain("NEXVISION_MASTER_KEY");
        expect(content).not.toContain("0123456789abcdef0123456789abcdef");
        expect(content).not.toContain("postgresql://");
      }
    }
  });

  it("executes end-to-end staging smoke journey across auth, MFA, tenancy, encrypted vault, onboarding, billing, audit, and platform admin", async () => {
    const agent = request.agent(app);
    const email = `stage10-smoke-${runTag}@nexvision.test`;
    const reg = await agent.post("/api/v1/auth/register").send({
      email,
      password: "StrongPassword!12345",
      displayName: "Stage10 Smoke User",
    });
    expect(reg.status).toBe(201);
    const userId = reg.body.user.id as string;
    createdUserIds.push(userId);

    // Email verification & MFA enrollment
    await db.prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    const enroll = await agent.post("/api/v1/auth/mfa/enroll");
    expect(enroll.status).toBe(200);
    const step = Math.floor(Date.now() / 1000 / 30);
    const confirm = await agent
      .post("/api/v1/auth/mfa/confirm")
      .send({ code: generateTotpCodeForStep(enroll.body.manualSecret, step) });
    expect(confirm.status).toBe(200);

    // Start onboarding, create org & workspace, store encrypted provider key
    expect((await agent.post("/api/v1/onboarding/start").send({ journeyType: "ENTERPRISE" })).status).toBe(200);
    const orgRes = await agent.post("/api/v1/onboarding/organization").send({
      name: `Stage10 Smoke Org ${runTag}`,
      idempotencyKey: `stage10-org-${runTag}`,
    });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    createdOrgIds.push(orgId);

    const wsRes = await agent.post("/api/v1/onboarding/workspace").send({
      name: `Stage10 Workspace ${runTag}`,
      organizationId: orgId,
    });
    expect(wsRes.status).toBe(201);
    const wsId = wsRes.body.workspace.id as string;

    const secretKey = `sk-stage10-smoke-${runTag}-secret`;
    const credRes = await agent.post(`/api/v1/workspaces/${wsId}/providers`).send({
      providerSlug: "openai",
      label: "Smoke Key",
      apiKey: secretKey,
    });
    expect(credRes.status).toBe(201);
    expect(JSON.stringify(credRes.body)).not.toContain(secretKey);

    // Check billing plans & usage summary
    expect((await agent.get("/api/v1/onboarding/plans")).status).toBe(200);
    expect((await agent.get(`/api/v1/organizations/${orgId}/usage`)).status).toBe(200);

    // Grant PLATFORM_SUPER_ADMIN and verify admin dashboard + observability + audit logs
    const superRole = await db.prisma.platformRole.findUnique({
      where: { key: "PLATFORM_SUPER_ADMIN" },
    });
    await db.prisma.platformAdminMembership.create({
      data: { userId, roleId: superRole!.id, isActive: true },
    });

    const [dashRes, obsRes, auditRes] = await Promise.all([
      agent.get("/api/v1/admin/dashboard"),
      agent.get("/api/v1/admin/observability/overview"),
      agent.get("/api/v1/admin/audit-logs?limit=10"),
    ]);
    expect(dashRes.status).toBe(200);
    expect(obsRes.status).toBe(200);
    expect(auditRes.status).toBe(200);
  }, 45_000);
});
