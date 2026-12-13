import "dotenv/config";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import { RedisCircuitBreaker } from "@nexvision/routing";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import type { Express } from "express";
import type { Redis } from "ioredis";

const parseSseFrames = (raw: string): Array<{ id: number; event: string; data: Record<string, unknown> }> => {
  const blocks = raw.split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0 && !b.startsWith(":"));
  return blocks.map((block) => {
    let id = 0;
    let event = "message";
    let dataStr = "{}";
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("id: ")) id = Number(line.slice(4));
      else if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) dataStr = line.slice(6);
    }
    return { id, event, data: JSON.parse(dataStr) as Record<string, unknown> };
  });
};

describe("Phase 2 API integration (PostgreSQL + Redis + SSE + Routing + Metering)", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;
  let httpAppServer: http.Server;
  let appPort: number;
  let providerMockServer: http.Server;
  let providerPort: number;

  const createdUserIds: string[] = [];
  const createdEmails: string[] = [];
  const createdGenerationIds: string[] = [];
  const runTag = randomUUID().slice(0, 8);
  let failOpenAiWith503 = false;
  let slowStreamMode = false;

  beforeAll(async () => {
    providerMockServer = http.createServer((req, res) => {
      if (req.url === "/v1/chat/completions") {
        if (failOpenAiWith503) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Overloaded", type: "server_error" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        if (slowStreamMode) {
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl_slow",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: { content: "Part 1 " }, finish_reason: null }],
            })}\n\n`,
          );
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.write(
                `data: ${JSON.stringify({
                  id: "cmpl_slow",
                  model: "gpt-4.1",
                  choices: [{ index: 0, delta: { content: "Part 2" }, finish_reason: "stop" }],
                })}\n\n`,
              );
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, 1500);
          req.on("close", () => clearTimeout(timer));
          return;
        }
        res.write(
          `data: ${JSON.stringify({
            id: "cmpl_1",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: { content: "Hello " }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "cmpl_1",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: { content: "NEXVISION" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.url === "/v1/messages") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const events = [
          {
            event: "message_start",
            data: {
              type: "message_start",
              message: {
                id: "msg_fb",
                type: "message",
                role: "assistant",
                model: "claude-sonnet-4-5",
                content: [],
                stop_reason: null,
                usage: { input_tokens: 50, output_tokens: 0, cache_read_input_tokens: 0 },
              },
            },
          },
          {
            event: "content_block_start",
            data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          },
          {
            event: "content_block_delta",
            data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Fallback Anthropic!" } },
          },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
          {
            event: "message_delta",
            data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } },
          },
          { event: "message_stop", data: { type: "message_stop" } },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
        }
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => providerMockServer.listen(0, "127.0.0.1", () => resolve()));
    providerPort = (providerMockServer.address() as AddressInfo).port;

    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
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
      testAllowHttpLocalhost: true,
    });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;

    httpAppServer = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => httpAppServer.once("listening", () => resolve()));
    appPort = (httpAppServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    if (createdGenerationIds.length > 0) {
      await db.prisma.billingUsageRecord.deleteMany({ where: { generationId: { in: createdGenerationIds } } });
    }
    if (createdUserIds.length > 0) {
      await db.prisma.workspace.deleteMany({ where: { ownerUserId: { in: createdUserIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    for (const email of createdEmails) {
      await redis.del(`auth:fail:email:${email}`, `auth:lock:email:${email}`);
    }
    await redis.del("cb:provider:failures:openai", "cb:provider:open_until:openai");
    await new Promise<void>((resolve, reject) => httpAppServer.close((e) => (e ? reject(e) : resolve())));
    await new Promise<void>((resolve, reject) => providerMockServer.close((e) => (e ? reject(e) : resolve())));
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  it("streams SSE, persists ordered events & immutable billing, supports reconnect, deduplicates idempotency, branches, and isolates tenants", async () => {
    const emailA = `p2-alice-${runTag}@nexvision.test`;
    const emailB = `p2-bob-${runTag}@nexvision.test`;
    createdEmails.push(emailA, emailB);

    const regA = await request(app).post("/api/v1/auth/register").send({
      email: emailA,
      password: "StrongPassword!12345",
      displayName: "Alice P2",
    });
    const regB = await request(app).post("/api/v1/auth/register").send({
      email: emailB,
      password: "StrongPassword!12345",
      displayName: "Bob P2",
    });
    createdUserIds.push(regA.body.user.id, regB.body.user.id);

    const tokenA = regA.body.accessToken as string;
    const tokenB = regB.body.accessToken as string;
    const wsA = regA.body.defaultWorkspaceId as string;

    // Store encrypted OpenAI and Anthropic credentials in Workspace A
    const oaCredRes = await request(app)
      .post(`/api/v1/workspaces/${wsA}/providers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        providerSlug: "openai",
        label: "oa-mock",
        apiKey: "sk-openai-vault-secret-1111",
        baseUrl: `http://127.0.0.1:${providerPort}/v1`,
      });
    expect(oaCredRes.status).toBe(201);

    const antCredRes = await request(app)
      .post(`/api/v1/workspaces/${wsA}/providers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        providerSlug: "anthropic",
        label: "ant-mock",
        apiKey: "sk-ant-vault-secret-2222",
        baseUrl: `http://127.0.0.1:${providerPort}`,
      });
    expect(antCredRes.status).toBe(201);

    // Create conversation
    const convRes = await request(app)
      .post(`/api/v1/workspaces/${wsA}/conversations`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ title: "Architecture Chat", systemPrompt: "Be precise." });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.conversation.id as string;

    // 1. Live SSE streaming via fetch against real Express HTTP socket
    const idemKey = `turn-1-${runTag}`;
    const sseResp = await fetch(`http://127.0.0.1:${appPort}/api/v1/conversations/${convId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenA}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "Idempotency-Key": idemKey,
      },
      body: JSON.stringify({
        content: "Say hello",
        mode: "manual",
        provider: "openai",
        model: "gpt-4.1",
      }),
    });
    expect(sseResp.status).toBe(200);
    const sseRaw = await sseResp.text();
    expect(sseRaw).not.toContain("sk-openai-vault-secret-1111");
    const frames = parseSseFrames(sseRaw);
    expect(frames.map((f) => f.event)).toEqual([
      "message.start",
      "content.delta",
      "content.delta",
      "usage.recorded",
      "message.done",
    ]);
    const genId = frames[0]!.data.generationId as string;
    const userMsgId = frames[0]!.data.userMessageId as string;
    createdGenerationIds.push(genId);

    // 2. Duplicate request prevention with same Idempotency-Key (returns existing without double-billing!)
    const dupRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${tokenA}`)
      .set("Idempotency-Key", idemKey)
      .send({
        content: "Say hello",
        mode: "manual",
        provider: "openai",
        model: "gpt-4.1",
      });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.deduplicated).toBe(true);
    expect(dupRes.body.generationId).toBe(genId);

    // 3. SSE reconnection via Last-Event-ID: 2 -> replays events 3, 4, 5 only!
    const reconnectResp = await fetch(`http://127.0.0.1:${appPort}/api/v1/generations/${genId}/events`, {
      headers: {
        Authorization: `Bearer ${tokenA}`,
        "Last-Event-ID": "2",
      },
    });
    expect(reconnectResp.status).toBe(200);
    const replayFrames = parseSseFrames(await reconnectResp.text());
    expect(replayFrames.map((f) => f.id)).toEqual([3, 4, 5]);

    // 4. Cross-tenant isolation: Bob CANNOT read Alice's conversation, generation events, or usage
    const bobConv = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(bobConv.status).toBe(403);

    const bobEvents = await request(app)
      .get(`/api/v1/generations/${genId}/events`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(bobEvents.status).toBe(403);

    const bobUsage = await request(app)
      .get(`/api/v1/workspaces/${wsA}/usage`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(bobUsage.status).toBe(403);

    // 5. Usage metering & BillingUsageRecord immutability trigger verification
    const usageRes = await request(app)
      .get(`/api/v1/workspaces/${wsA}/usage`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.summary.totalRequests).toBe(1);
    expect(usageRes.body.recentBillingRecords).toHaveLength(1);
    const billingRecordId = usageRes.body.recentBillingRecords[0].id as string;

    await expect(
      db.prisma.billingUsageRecord.update({
        where: { id: billingRecordId },
        data: { inputTokens: 999 },
      }),
    ).rejects.toThrow(/immutable/);

    // 6. Regeneration & Branching
    const regenRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${tokenA}`)
      .set("Accept", "text/event-stream")
      .send({
        regenerateFromUserMessageId: userMsgId,
        mode: "manual",
        provider: "openai",
        model: "gpt-4.1",
      });
    expect(regenRes.status).toBe(200);
    const regenFrames = parseSseFrames(regenRes.text);
    createdGenerationIds.push(regenFrames[0]!.data.generationId as string);

    const convDetail = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(convDetail.status).toBe(200);
    expect(convDetail.body.branches.length).toBeGreaterThanOrEqual(2);
    expect(convDetail.body.activeThread).toHaveLength(2);

    // 7. Generation cancellation (/stop) on a slow in-flight stream
    slowStreamMode = true;
    const cancelStart = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        content: "Slow stream",
        mode: "manual",
        provider: "openai",
        model: "gpt-4.1",
      });
    expect(cancelStart.status).toBe(202);
    const slowGenId = cancelStart.body.generationId as string;

    await new Promise((r) => setTimeout(r, 120));
    const stopRes = await request(app)
      .post(`/api/v1/generations/${slowGenId}/stop`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.abortSignaled).toBe(true);

    // Reconnect to cancelled generation to observe terminal generation.stopped event
    const stoppedStream = await fetch(`http://127.0.0.1:${appPort}/api/v1/generations/${slowGenId}/events`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const stoppedFrames = parseSseFrames(await stoppedStream.text());
    expect(stoppedFrames.some((f) => f.event === "generation.stopped")).toBe(true);
    slowStreamMode = false;

    // 8. Redis circuit breaker + pre-stream 503 fallback to Anthropic
    failOpenAiWith503 = true;
    const fallbackResp = await fetch(`http://127.0.0.1:${appPort}/api/v1/conversations/${convId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenA}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        content: "Fallback please",
        mode: "manual",
        provider: "openai",
        model: "gpt-4.1",
        fallbackCandidates: [{ provider: "anthropic", modelId: "claude-sonnet-4-5" }],
      }),
    });
    expect(fallbackResp.status).toBe(200);
    const fbFrames = parseSseFrames(await fallbackResp.text());
    createdGenerationIds.push(fbFrames[0]!.data.generationId as string);
    expect(fbFrames[0]!.data.provider).toBe("anthropic");
    expect(fbFrames.some((f) => f.event === "content.delta" && f.data.delta === "Fallback Anthropic!")).toBe(true);

    // Verify real Redis circuit breaker recorded the OpenAI failures
    const cb = new RedisCircuitBreaker(redis);
    const oaStatus = await cb.getProviderStatus("openai");
    expect(oaStatus.failures).toBeGreaterThanOrEqual(1);
    failOpenAiWith503 = false;

    // 9. Edit message + switch branch + model preferences/org policy restriction
    const editRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${tokenA}`)
      .set("Accept", "text/event-stream")
      .send({
        content: "Edited prompt",
        editMessageId: userMsgId,
        mode: "manual",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
      });
    expect(editRes.status).toBe(200);
    const editFrames = parseSseFrames(editRes.text);
    createdGenerationIds.push(editFrames[0]!.data.generationId as string);

    const afterEditConv = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set("Authorization", `Bearer ${tokenA}`);
    const mainBranch = (afterEditConv.body.branches as Array<{ id: string; name: string }>).find(
      (b) => b.name === "main",
    );
    expect(mainBranch).toBeDefined();

    const switchRes = await request(app)
      .post(`/api/v1/conversations/${convId}/branch`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ action: "switch", branchId: mainBranch!.id });
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.conversation.activeBranchId).toBe(mainBranch!.id);

    const prefRes = await request(app)
      .put(`/api/v1/workspaces/${wsA}/model-preferences`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        mode: "MANUAL",
        preferredProvider: "anthropic",
        preferredModel: "claude-sonnet-4-5",
        orgPolicy: { blockedProviders: ["openai"] },
      });
    expect(prefRes.status).toBe(200);

    const modelsRes = await request(app)
      .get(`/api/v1/workspaces/${wsA}/models`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(modelsRes.status).toBe(200);
    const oaModelEntry = (modelsRes.body.models as Array<{ provider: string; blockedByOrg: boolean }>).find(
      (m) => m.provider === "openai",
    );
    expect(oaModelEntry?.blockedByOrg).toBe(true);

    const blockedDispatch = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        content: "Should be blocked",
        mode: "manual",
        provider: "openai",
        model: "gpt-4.1",
      });
    expect(blockedDispatch.status).toBe(403);
  });
});
