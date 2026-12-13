import "dotenv/config";
import { randomUUID } from "node:crypto";
import express, { type Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import type { Redis } from "ioredis";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { createErrorHandler } from "../middleware/errorHandler.js";

describe("Phase 4 Stage 7 Comprehensive Security Regression Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const rateLimitKeysToClean: string[] = [];

  beforeAll(async () => {
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      ALLOW_LOCAL_PROVIDER_URLS: "false",
    });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    redis = createRedisClient(config.redisUrl, logger);
    await ensureBaselineSeedData(db.prisma);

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
    for (const k of rateLimitKeysToClean) {
      await redis.del(k).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined);
    }
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  it("enforces full multi-tenant isolation, upload security, SSRF controls, memory policy, rate limits, and session revocation", async () => {
    // 1. Register Tenant A and Tenant B
    const regA = await request(app).post("/api/v1/auth/register").send({
      email: `sec-a-${runTag}@nexvision.test`,
      password: "SecurityTenantAPassword!123",
      displayName: "Tenant A",
    });
    expect(regA.status).toBe(201);
    createdUserIds.push(regA.body.user.id);
    const tokenA = regA.body.accessToken as string;
    const refreshA = regA.body.refreshToken as string;
    const wsA = regA.body.defaultWorkspaceId as string;

    const regB = await request(app).post("/api/v1/auth/register").send({
      email: `sec-b-${runTag}@nexvision.test`,
      password: "SecurityTenantBPassword!123",
      displayName: "Tenant B",
    });
    expect(regB.status).toBe(201);
    createdUserIds.push(regB.body.user.id);
    const tokenB = regB.body.accessToken as string;
    const wsB = regB.body.defaultWorkspaceId as string;

    // 2. Cross-workspace access denial (Workspace & Usage)
    const crossWs = await request(app)
      .get(`/api/v1/workspaces/${wsA}/usage`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(crossWs.status).toBe(403);

    // 3. Unauthorized project access & modification
    const projA = await request(app)
      .post(`/api/v1/workspaces/${wsA}/projects`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: "Tenant A Confidential Project", instructions: "Secret instructions." });
    expect(projA.status).toBe(201);
    const projectAId = projA.body.project.id as string;

    expect(
      (await request(app).get(`/api/v1/projects/${projectAId}`).set("Authorization", `Bearer ${tokenB}`)).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/v1/projects/${projectAId}`)
          .set("Authorization", `Bearer ${tokenB}`)
          .send({ name: "Hijacked" })
      ).status,
    ).toBe(403);
    expect(
      (await request(app).delete(`/api/v1/projects/${projectAId}`).set("Authorization", `Bearer ${tokenB}`)).status,
    ).toBe(403);

    // 4. Unauthorized document retrieval, upload validation & retrieval isolation
    const uploadA = await request(app)
      .post(`/api/v1/workspaces/${wsA}/documents`)
      .set("Authorization", `Bearer ${tokenA}`)
      .field("projectId", projectAId)
      .attach("file", Buffer.from("# Classified Runbook\n\nInternal deployment architecture details.\n"), {
        filename: "classified.md",
        contentType: "text/markdown",
      });
    expect(uploadA.status).toBe(201);
    const docAId = uploadA.body.document.id as string;

    // Wait briefly for inline BullMQ worker to complete docA indexing
    for (let i = 0; i < 40; i++) {
      const st = await request(app)
        .get(`/api/v1/documents/${docAId}/status`)
        .set("Authorization", `Bearer ${tokenA}`);
      if (st.body.status === "COMPLETED") break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // Tenant B denied on GET /documents/:id, /status, /reprocess, and DELETE /documents/:id
    expect((await request(app).get(`/api/v1/documents/${docAId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).get(`/api/v1/documents/${docAId}/status`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).post(`/api/v1/documents/${docAId}/reprocess`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).delete(`/api/v1/documents/${docAId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);

    // Retrieval cross-tenant denial (cannot search Tenant A projectId from Tenant B workspace or any route)
    const crossSearch = await request(app)
      .post(`/api/v1/workspaces/${wsB}/documents/search`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ query: "Classified Runbook", projectId: projectAId, limit: 5 });
    expect([403, 404]).toContain(crossSearch.status);

    const ownWsSearch = await request(app)
      .post(`/api/v1/workspaces/${wsB}/documents/search`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ query: "Classified Runbook", limit: 5 });
    expect(ownWsSearch.status).toBe(200);
    expect(ownWsSearch.body.citations).toHaveLength(0);

    // Invalid upload rejection: PE executable disguised as PDF + fake non-ZIP DOCX + unsupported .exe
    const fakePdfRes = await request(app)
      .post(`/api/v1/workspaces/${wsA}/documents`)
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", Buffer.from("MZ\x90\x00This is an executable disguised as PDF"), {
        filename: "payload.pdf",
        contentType: "application/pdf",
      });
    expect(fakePdfRes.status).toBe(400);

    const fakeDocxRes = await request(app)
      .post(`/api/v1/workspaces/${wsA}/documents`)
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", Buffer.from("<html><script>alert(1)</script></html>"), {
        filename: "malware.docx",
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
    expect(fakeDocxRes.status).toBe(400);

    const exeRes = await request(app)
      .post(`/api/v1/workspaces/${wsA}/documents`)
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", Buffer.from("binary"), {
        filename: "dropper.exe",
        contentType: "application/octet-stream",
      });
    expect(exeRes.status).toBe(400);

    // 5. Unauthorized artifact access
    const artA = await request(app)
      .post(`/api/v1/workspaces/${wsA}/artifacts`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ kind: "HTML", title: "Tenant A Widget", content: "<div>Private</div>" });
    expect(artA.status).toBe(201);
    const artifactAId = artA.body.artifact.id as string;

    expect((await request(app).get(`/api/v1/artifacts/${artifactAId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/artifacts/${artifactAId}/versions`)
          .set("Authorization", `Bearer ${tokenB}`)
          .send({ content: "<div>Defaced</div>" })
      ).status,
    ).toBe(403);

    // 6. Provider credential isolation & SSRF rejection
    const ssrfMeta = await request(app)
      .post(`/api/v1/workspaces/${wsA}/providers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        providerSlug: "openai",
        label: "Metadata SSRF",
        apiKey: "sk-test-ssrf-1234",
        baseUrl: "http://169.254.169.254/latest/meta-data/",
      });
    expect(ssrfMeta.status).toBe(400);
    expect(ssrfMeta.body.error.code).toBe("SSRF_BLOCKED");

    const ssrfLoopback = await request(app)
      .post(`/api/v1/workspaces/${wsA}/providers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        providerSlug: "ollama",
        label: "Loopback SSRF",
        baseUrl: "http://127.0.0.1:11434",
      });
    expect(ssrfLoopback.status).toBe(400);
    expect(ssrfLoopback.body.error.code).toBe("SSRF_BLOCKED");

    const validCred = await request(app)
      .post(`/api/v1/workspaces/${wsA}/providers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        providerSlug: "openai",
        label: "Vaulted OpenAI Key",
        apiKey: "sk-secret-raw-token-never-exposed-9999",
      });
    expect(validCred.status).toBe(201);
    expect(JSON.stringify(validCred.body)).not.toContain("sk-secret-raw-token-never-exposed-9999");

    const credId = validCred.body.credential.id as string;
    expect(
      (await request(app).get(`/api/v1/workspaces/${wsA}/providers`).set("Authorization", `Bearer ${tokenB}`)).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/v1/workspaces/${wsA}/providers/${credId}`)
          .set("Authorization", `Bearer ${tokenB}`)
      ).status,
    ).toBe(403);

    // 7. Project memory isolation & secret guard
    const secretMem = await request(app)
      .post(`/api/v1/projects/${projectAId}/memories`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        memoryType: "USER_FACT",
        title: "Forbidden Key Storage",
        content: "Use sk-proj-abcdefghijklmnopqrstuvwxyz123456 for production.",
      });
    expect(secretMem.status).toBe(400);

    const validMem = await request(app)
      .post(`/api/v1/projects/${projectAId}/memories`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        memoryType: "USER_FACT",
        title: "Strict Compliance Standard",
        content: "All PII exports require redaction review.",
      });
    expect(validMem.status).toBe(201);
    const memId = validMem.body.memory.id as string;

    expect((await request(app).get(`/api/v1/projects/${projectAId}/memories`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).delete(`/api/v1/memories/${memId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);

    // 8. Rate-limit enforcement verification via isolated Redis bucket
    const bucket = `sec-test-${runTag}`;
    rateLimitKeysToClean.push(`ratelimit:${bucket}:test-subject`);
    const rlApp = express();
    rlApp.get(
      "/limited",
      createRateLimiter(redis, {
        bucket,
        maxRequests: 3,
        windowMs: 30_000,
        keyGenerator: () => "test-subject",
      }),
      (_req, res) => res.status(200).json({ ok: true }),
    );
    rlApp.use(createErrorHandler(createLogger({ level: "silent", environment: "test" })));
    expect((await request(rlApp).get("/limited")).status).toBe(200);
    expect((await request(rlApp).get("/limited")).status).toBe(200);
    expect((await request(rlApp).get("/limited")).status).toBe(200);
    const limitedRes = await request(rlApp).get("/limited");
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.body.error.code).toBe("RATE_LIMITED");
    expect(Number(limitedRes.headers["retry-after"])).toBeGreaterThanOrEqual(1);

    // 9. Refresh-token rotation, replay reuse detection & logout session revocation
    const rotated = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: refreshA });
    expect(rotated.status).toBe(200);
    const newAccessA = rotated.body.accessToken as string;
    const newRefreshA = rotated.body.refreshToken as string;
    expect(newRefreshA).not.toBe(refreshA);

    // Replay of already-rotated token triggers family revocation & 401
    const replay = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: refreshA });
    expect(replay.status).toBe(401);

    // Session family revoked -> even the previously rotated newRefreshA is now rejected
    const postRevokeRefresh = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: newRefreshA });
    expect(postRevokeRefresh.status).toBe(401);

    // Re-login & explicit logout revokes access token immediately
    const loginA2 = await request(app).post("/api/v1/auth/login").send({
      email: `sec-a-${runTag}@nexvision.test`,
      password: "SecurityTenantAPassword!123",
    });
    expect(loginA2.status).toBe(200);
    const activeTokenA2 = loginA2.body.accessToken as string;
    expect(newAccessA).not.toBe(activeTokenA2);

    const logoutRes = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${activeTokenA2}`);
    expect(logoutRes.status).toBe(204);

    const meAfterLogout = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${activeTokenA2}`);
    expect(meAfterLogout.status).toBe(401);
  }, 20_000);
});
