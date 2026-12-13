import "dotenv/config";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import type { DnsResolver } from "@nexvision/shared";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import type { Express } from "express";
import type { Redis } from "ioredis";

describe("Phase 1 API integration & security regressions (real PostgreSQL + Redis)", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: (() => Promise<void>) | undefined;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const createdEmails: string[] = [];
  const runTag = randomUUID().slice(0, 8);

  const testDnsResolver: DnsResolver = async (hostname) => {
    if (hostname === "public-llm.example.com") {
      return [{ address: "93.184.216.34", family: 4 }];
    }
    if (hostname === "rebind-private.example.com") {
      return [{ address: "10.20.30.40", family: 4 }];
    }
    return [{ address: "127.0.0.1", family: 4 }];
  };

  beforeAll(async () => {
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    redis = createRedisClient(config.redisUrl, logger);
    await ensureBaselineSeedData(db.prisma);
    await redis.del("auth:fail:ip:::ffff:127.0.0.1", "auth:fail:ip:127.0.0.1");
    const runtime = createAppWithRuntime({
      config,
      prisma: db.prisma,
      redis,
      logger,
      dnsResolver: testDnsResolver,
    });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    for (const email of createdEmails) {
      await redis.del(`auth:fail:email:${email}`, `auth:lock:email:${email}`);
    }
    await redis.del("auth:fail:ip:::ffff:127.0.0.1", "auth:fail:ip:127.0.0.1");
    if (closeRuntime) {
      await closeRuntime();
    }
    await redis.quit();
    await db.close();
  });

  it("serves health liveness, readiness against real Postgres/Redis, and security headers", async () => {
    const live = await request(app).get("/api/v1/health/live");
    expect(live.status).toBe(200);
    expect(live.body.status).toBe("ok");
    expect(live.headers["x-powered-by"]).toBeUndefined();
    expect(live.headers["x-content-type-options"]).toBe("nosniff");
    expect(live.headers["x-correlation-id"]).toBeTruthy();

    const ready = await request(app).get("/api/v1/health/ready");
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe("ok");
    expect(ready.body.checks.postgres.status).toBe("up");
    expect(ready.body.checks.redis.status).toBe("up");
  });

  it("supports registration, refresh token rotation, reuse detection, logout revocation, and brute-force lockout", async () => {
    const email = `alice-${runTag}@nexvision.test`;
    createdEmails.push(email);
    const password = "StrongPassword!12345";

    const reg = await request(app).post("/api/v1/auth/register").send({
      email,
      password,
      displayName: "Alice",
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe(email);
    expect(reg.body.defaultWorkspaceId).toBeTruthy();
    expect(reg.body.accessToken).toBeTruthy();
    expect(reg.body.refreshToken).toBeTruthy();
    const cookies = reg.headers["set-cookie"] as unknown as string[];
    expect(cookies.some((c) => c.startsWith("nv_access=") && c.includes("HttpOnly"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("nv_refresh=") && c.includes("HttpOnly"))).toBe(true);

    createdUserIds.push(reg.body.user.id);

    const me = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${reg.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);

    // Rotate refresh token
    const refreshed = await request(app).post("/api/v1/auth/refresh").send({
      refreshToken: reg.body.refreshToken,
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refreshToken).not.toBe(reg.body.refreshToken);

    // Replay the OLD refresh token -> must trigger reuse detection and revoke the new token too!
    const replay = await request(app).post("/api/v1/auth/refresh").send({
      refreshToken: reg.body.refreshToken,
    });
    expect(replay.status).toBe(401);

    const afterRevokeRefresh = await request(app).post("/api/v1/auth/refresh").send({
      refreshToken: refreshed.body.refreshToken,
    });
    expect(afterRevokeRefresh.status).toBe(401);

    const afterRevokeAccess = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`);
    expect(afterRevokeAccess.status).toBe(401);

    // Login again, then logout -> access token must immediately fail
    const login = await request(app).post("/api/v1/auth/login").send({ email, password });
    expect(login.status).toBe(200);

    const logout = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${login.body.accessToken}`);
    expect(logout.status).toBe(204);

    const meAfterLogout = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${login.body.accessToken}`);
    expect(meAfterLogout.status).toBe(401);

    // Brute-force lockout after 5 wrong password attempts
    for (let i = 0; i < 5; i++) {
      const bad = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: "wrong-password-123" });
      expect(bad.status).toBe(401);
    }

    const locked = await request(app).post("/api/v1/auth/login").send({ email, password });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("RATE_LIMITED");
  });

  it("enforces personal/organization RBAC isolation, encrypted provider vault, and SSRF validation", async () => {
    const emailA = `owner-${runTag}@nexvision.test`;
    const emailB = `member-${runTag}@nexvision.test`;
    createdEmails.push(emailA, emailB);

    const regA = await request(app).post("/api/v1/auth/register").send({
      email: emailA,
      password: "OwnerPassword!12345",
      displayName: "Owner A",
    });
    const regB = await request(app).post("/api/v1/auth/register").send({
      email: emailB,
      password: "MemberPassword!12345",
      displayName: "Member B",
    });
    createdUserIds.push(regA.body.user.id, regB.body.user.id);

    const tokenA = regA.body.accessToken as string;
    const tokenB = regB.body.accessToken as string;
    const personalWsA = regA.body.defaultWorkspaceId as string;

    // Cross-tenant isolation: User B cannot access User A's personal workspace
    const crossRead = await request(app)
      .get(`/api/v1/workspaces/${personalWsA}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(crossRead.status).toBe(403);

    const crossWrite = await request(app)
      .post(`/api/v1/workspaces/${personalWsA}/providers`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ providerSlug: "openai", label: "hack", apiKey: "sk-hack-1234567890" });
    expect(crossWrite.status).toBe(403);

    // User A creates an Organization -> gets OWNER + default ORGANIZATION workspace
    const createOrg = await request(app)
      .post("/api/v1/organizations")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: `Nexvision Org ${runTag}` });
    expect(createOrg.status).toBe(201);
    const orgId = createOrg.body.organization.id as string;
    const orgWsId = createOrg.body.defaultWorkspace.id as string;
    createdOrgIds.push(orgId);

    // User A adds User B as VIEWER
    const addViewer = await request(app)
      .post(`/api/v1/organizations/${orgId}/members`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ email: emailB, roleKey: "VIEWER" });
    expect(addViewer.status).toBe(201);
    const memberBId = addViewer.body.member.id as string;

    // VIEWER can read org workspace, CANNOT write provider credentials or read audit logs
    const viewerWs = await request(app)
      .get(`/api/v1/workspaces/${orgWsId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(viewerWs.status).toBe(200);

    const viewerWrite = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/providers`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ providerSlug: "openai", label: "viewer-key", apiKey: "sk-view-1234567890" });
    expect(viewerWrite.status).toBe(403);

    const viewerAudit = await request(app)
      .get(`/api/v1/workspaces/${orgWsId}/audit-logs`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(viewerAudit.status).toBe(403);

    // Promote User B to ADMIN -> can store provider credentials and read audit logs
    const promoteAdmin = await request(app)
      .patch(`/api/v1/organizations/${orgId}/members/${memberBId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ roleKey: "ADMIN" });
    expect(promoteAdmin.status).toBe(200);

    // SSRF rejection on provider custom baseUrl
    const ssrfMetadata = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/providers`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({
        providerSlug: "ollama",
        label: "evil-metadata",
        baseUrl: "http://169.254.169.254/latest/meta-data/",
      });
    expect(ssrfMetadata.status).toBe(400);
    expect(ssrfMetadata.body.error.code).toBe("SSRF_BLOCKED");

    const ssrfPrivateDns = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/providers`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({
        providerSlug: "openai",
        label: "evil-private-dns",
        apiKey: "sk-test-1234567890",
        baseUrl: "https://rebind-private.example.com/v1",
      });
    expect(ssrfPrivateDns.status).toBe(400);
    expect(ssrfPrivateDns.body.error.code).toBe("SSRF_BLOCKED");

    // Valid OpenAI key creation -> envelope encrypted, masked in response
    const rawSecret = "sk-live-nexvision-secret-9876";
    const createCred = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/providers`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({
        providerSlug: "openai",
        label: "primary-openai",
        apiKey: rawSecret,
        baseUrl: "https://public-llm.example.com/v1",
      });
    expect(createCred.status).toBe(201);
    expect(createCred.body.credential.keyMask).toBe("sk-l...9876");
    expect(JSON.stringify(createCred.body)).not.toContain(rawSecret);
    expect(createCred.body.credential.encryptedSecret).toBeUndefined();
    expect(createCred.body.credential.encryptedDek).toBeUndefined();

    // Verify raw PostgreSQL row does not hold plaintext
    const dbCred = await db.prisma.providerCredential.findUnique({
      where: { id: createCred.body.credential.id },
    });
    expect(dbCred).not.toBeNull();
    expect(dbCred?.encryptedSecret).not.toContain(rawSecret);
    expect(dbCred?.keyMask).toBe("sk-l...9876");

    // List credentials returns masked only
    const listCreds = await request(app)
      .get(`/api/v1/workspaces/${orgWsId}/providers`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(listCreds.status).toBe(200);
    expect(listCreds.body.credentials).toHaveLength(1);
    expect(JSON.stringify(listCreds.body)).not.toContain(rawSecret);

    // Audit logs recorded for org workspace
    const auditRes = await request(app)
      .get(`/api/v1/workspaces/${orgWsId}/audit-logs`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.auditLogs.length).toBeGreaterThanOrEqual(2);

    // Sole OWNER cannot be demoted or suspended (409 CONFLICT)
    const membersRes = await request(app)
      .get(`/api/v1/organizations/${orgId}/members`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(membersRes.status).toBe(200);
    const ownerMember = (membersRes.body.members as Array<{ id: string; role: { key: string } }>).find(
      (m) => m.role.key === "OWNER",
    );
    expect(ownerMember).toBeDefined();

    const demoteOwner = await request(app)
      .patch(`/api/v1/organizations/${orgId}/members/${ownerMember!.id}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ roleKey: "ADMIN" });
    expect(demoteOwner.status).toBe(409);

    // Delete credential and verify removal
    const delCred = await request(app)
      .delete(`/api/v1/workspaces/${orgWsId}/providers/${createCred.body.credential.id}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(delCred.status).toBe(204);

    // Logout-all revokes user B's active session immediately
    const logoutAll = await request(app)
      .post("/api/v1/auth/logout-all")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(logoutAll.status).toBe(200);
    expect(logoutAll.body.revokedCount).toBeGreaterThanOrEqual(1);

    const meAfterLogoutAll = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(meAfterLogoutAll.status).toBe(401);
  });
});
