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
import { WORKER_HEARTBEAT_KEY } from "../documents/documentQueue.js";

describe("Phase 7 Stage 7 Observability, Tracing, Metrics, Health, SLO & Alerting Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];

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
    if (createdUserIds.length > 0) {
      await db.prisma.user
        .deleteMany({ where: { id: { in: createdUserIds } } })
        .catch(() => undefined);
    }
    await closeRuntime?.();
    await redis?.quit();
    await db?.close();
  });

  it("exposes health/readiness/worker probes, propagates W3C traceparent, exports Prometheus metrics, tracks errors/SLOs/alerts, and enforces platform RBAC", async () => {
    // 1. Health endpoints & secret non-disclosure
    const [liveRes, readyRes, depsRes] = await Promise.all([
      request(app).get("/api/v1/health/live"),
      request(app).get("/api/v1/health/ready"),
      request(app).get("/api/v1/health/dependencies"),
    ]);
    expect(liveRes.status).toBe(200);
    expect(readyRes.status).toBe(200);
    expect(depsRes.status).toBe(200);
    expect(JSON.stringify(depsRes.body)).not.toContain("postgresql://");

    // Worker heartbeat missing vs present
    await redis.del(WORKER_HEARTBEAT_KEY);
    const workerMissing = await request(app).get("/api/v1/health/workers");
    expect(workerMissing.status).toBe(200);
    expect(workerMissing.body.status).toBe("unavailable");

    await redis.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), "EX", 60);
    const workerHealthy = await request(app).get("/api/v1/health/workers");
    expect(workerHealthy.body.status).toBe("healthy");
    expect(workerHealthy.body.queues.length).toBeGreaterThanOrEqual(1);

    // 2. W3C traceparent & correlationId propagation
    const traceId = "abcdef0123456789abcdef0123456789";
    const tp = `00-${traceId}-1122334455667788-01`;
    const corrId = `corr-${runTag}`;
    const tracedRes = await request(app)
      .get("/api/v1/health/live")
      .set("x-correlation-id", corrId)
      .set("traceparent", tp);
    expect(tracedRes.headers["x-correlation-id"]).toBe(corrId);
    expect(tracedRes.headers["x-trace-id"]).toBe(traceId);

    // Trigger a 401 to populate ErrorTracker without leaking stack traces
    const unauthRes = await request(app).get("/api/v1/nonexistent-stage7-probe");
    expect(unauthRes.status).toBe(401);
    expect(JSON.stringify(unauthRes.body)).not.toContain("stack");

    // 3. Ordinary user is denied access to platform observability endpoints
    const normalAgent = request.agent(app);
    const normalReg = await normalAgent.post("/api/v1/auth/register").send({
      email: `stage7-user-${runTag}@nexvision.test`,
      password: "StrongPassword!12345",
      displayName: "Stage7 Normal User",
    });
    expect(normalReg.status).toBe(201);
    createdUserIds.push(normalReg.body.user.id);

    expect((await normalAgent.get("/api/v1/admin/observability/overview")).status).toBe(403);
    expect((await normalAgent.get("/api/v1/admin/observability/metrics")).status).toBe(403);
    expect((await normalAgent.get("/api/v1/admin/observability/traces")).status).toBe(403);

    // 4. Verified + MFA Platform Super Admin inspects observability overview, Prometheus metrics, traces, errors, and alerts
    const adminAgent = request.agent(app);
    const adminReg = await adminAgent.post("/api/v1/auth/register").send({
      email: `stage7-admin-${runTag}@nexvision.test`,
      password: "StrongPassword!12345",
      displayName: "Stage7 Platform Admin",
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

    const [ovRes, metRes, trRes, errRes, alRes] = await Promise.all([
      adminAgent.get("/api/v1/admin/observability/overview"),
      adminAgent.get("/api/v1/admin/observability/metrics"),
      adminAgent.get("/api/v1/admin/observability/traces?limit=25"),
      adminAgent.get("/api/v1/admin/observability/errors?limit=25"),
      adminAgent.get("/api/v1/admin/observability/alerts"),
    ]);

    expect(ovRes.status).toBe(200);
    expect(ovRes.body.slos.length).toBeGreaterThanOrEqual(2);
    expect(metRes.status).toBe(200);
    expect(metRes.text).toContain("nexvision_http_requests_total");
    expect(metRes.text).toContain("nexvision_http_request_duration_ms_bucket");
    expect(trRes.status).toBe(200);
    expect((trRes.body.spans as Array<{ traceId: string }>).some((s) => s.traceId === traceId)).toBe(true);
    expect(errRes.status).toBe(200);
    expect(errRes.body.errorGroups.length).toBeGreaterThanOrEqual(1);
    expect(alRes.status).toBe(200);
  }, 45_000);
});
