import "dotenv/config";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import type { Express } from "express";
import type { Redis } from "ioredis";

describe("Phase 4 Stage 3 Project Knowledge & Memory Integration", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;
  let chatWireServer: http.Server;
  let wirePort: number;
  let capturedPrompts: string[] = [];

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const runTag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    chatWireServer = http.createServer((req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          capturedPrompts.push(raw);
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-mem",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: { content: "Acknowledged project memory." }, finish_reason: null }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-mem",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 30, completion_tokens: 5 },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => chatWireServer.listen(0, "127.0.0.1", () => resolve()));
    wirePort = (chatWireServer.address() as AddressInfo).port;

    const config = loadConfig({ ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent" });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    redis = createRedisClient(config.redisUrl, logger);
    await ensureBaselineSeedData(db.prisma);

    const runtime = createAppWithRuntime({
      config,
      prisma: db.prisma,
      redis,
      logger,
      testAllowHttpLocalhost: true,
    });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
    }
    if (createdUserIds.length > 0) {
      await db.prisma.billingUsageRecord.deleteMany({ where: { userId: { in: createdUserIds } } });
      await db.prisma.organization.deleteMany({ where: { createdById: { in: createdUserIds } } });
      await db.prisma.workspace.deleteMany({ where: { ownerUserId: { in: createdUserIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await new Promise<void>((resolve) => chatWireServer.close(() => resolve()));
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  it("enforces memory RBAC, blocks secrets, injects approved memories into project turns, and stops retrieval after deletion", async () => {
    const ownerAgent = request.agent(app);
    const ownerReg = await ownerAgent.post("/api/v1/auth/register").send({
      email: `p4-mem-owner-${runTag}@nexvision.test`,
      password: "SuperSecurePassword!123",
      displayName: "Memory Owner",
    });
    expect(ownerReg.status).toBe(201);
    createdUserIds.push(ownerReg.body.user.id);

    const viewerAgent = request.agent(app);
    const viewerEmail = `p4-mem-viewer-${runTag}@nexvision.test`;
    const viewerReg = await viewerAgent.post("/api/v1/auth/register").send({
      email: viewerEmail,
      password: "SuperSecurePassword!123",
      displayName: "Memory Viewer",
    });
    expect(viewerReg.status).toBe(201);
    createdUserIds.push(viewerReg.body.user.id);

    const orgRes = await ownerAgent
      .post("/api/v1/organizations")
      .send({ name: `Memory Org ${runTag}` });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    const orgWsId = orgRes.body.defaultWorkspace.id as string;
    createdOrgIds.push(orgId);

    await ownerAgent
      .post(`/api/v1/organizations/${orgId}/members`)
      .send({ email: viewerEmail, roleKey: "MEMBER" });

    await ownerAgent.post(`/api/v1/workspaces/${orgWsId}/providers`).send({
      providerSlug: "openai",
      label: "Wire Chat",
      apiKey: "sk-wire-chat-test-1234",
      baseUrl: `http://127.0.0.1:${wirePort}/v1`,
    });

    const projRes = await ownerAgent.post(`/api/v1/workspaces/${orgWsId}/projects`).send({
      name: "Memory Test Project",
      instructions: "Follow compliance checklists strictly.",
    });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.project.id as string;

    // Assign viewerAgent as explicit VIEWER on project
    await ownerAgent
      .post(`/api/v1/projects/${projectId}/members`)
      .send({ email: viewerEmail, role: "VIEWER" });

    // Reject storing API key secret in memory
    const secretReject = await ownerAgent.post(`/api/v1/projects/${projectId}/memories`).send({
      memoryType: "USER_FACT",
      title: "Leaked key",
      content: "Never paste sk-proj-1234567890abcdefghij here",
    });
    expect(secretReject.status).toBe(400);

    // VIEWER cannot create memory
    const viewerCreate = await viewerAgent.post(`/api/v1/projects/${projectId}/memories`).send({
      memoryType: "USER_FACT",
      title: "Unauthorized",
      content: "Should fail",
    });
    expect(viewerCreate.status).toBe(403);

    // Owner creates APPROVED memory + PENDING memory
    const m1Res = await ownerAgent.post(`/api/v1/projects/${projectId}/memories`).send({
      memoryType: "USER_FACT",
      status: "APPROVED",
      title: "Deployment Region",
      content: "Primary EU database resides in eu-central-1.",
      sourceRef: "architecture-adr-04",
    });
    expect(m1Res.status).toBe(201);
    const memId = m1Res.body.memory.id as string;

    await ownerAgent.post(`/api/v1/projects/${projectId}/memories`).send({
      memoryType: "USER_FACT",
      status: "PENDING_APPROVAL",
      title: "Draft Hypothesis",
      content: "Unverified draft note should NOT be injected.",
    });

    // Update memory -> version 2
    const patchRes = await ownerAgent.patch(`/api/v1/memories/${memId}`).send({
      content: "Primary EU database resides in eu-central-1 with TLS required.",
      changeReason: "Added TLS constraint",
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.memory.version).toBe(2);

    // Start project conversation and verify approved memory injected into model call
    const convRes = await ownerAgent
      .post(`/api/v1/projects/${projectId}/conversations`)
      .send({ title: "Memory Verification Thread" });
    const convId = convRes.body.conversation.id as string;

    capturedPrompts = [];
    const turn1 = await ownerAgent.post(`/api/v1/conversations/${convId}/messages`).send({
      content: "Where is our EU database deployed?",
      mode: "manual",
      provider: "openai",
      model: "gpt-4.1",
    });
    expect(turn1.status).toBe(202);
    await new Promise((r) => setTimeout(r, 400));

    expect(capturedPrompts.length).toBeGreaterThanOrEqual(1);
    expect(capturedPrompts[0]).toContain("eu-central-1 with TLS required");
    expect(capturedPrompts[0]).not.toContain("Unverified draft note");

    // Delete memory -> must NOT appear in next turn or GET /memories
    const delRes = await ownerAgent.delete(`/api/v1/memories/${memId}`);
    expect(delRes.status).toBe(204);

    const listAfterDel = await ownerAgent.get(`/api/v1/projects/${projectId}/memories`);
    expect(
      (listAfterDel.body.memories as Array<{ id: string }>).some((m) => m.id === memId),
    ).toBe(false);

    capturedPrompts = [];
    const turn2 = await ownerAgent.post(`/api/v1/conversations/${convId}/messages`).send({
      content: "Repeat the deployment region check",
      mode: "manual",
      provider: "openai",
      model: "gpt-4.1",
    });
    expect(turn2.status).toBe(202);
    await new Promise((r) => setTimeout(r, 400));
    expect(capturedPrompts[0]).not.toContain("eu-central-1 with TLS required");
  }, 20_000);
});
