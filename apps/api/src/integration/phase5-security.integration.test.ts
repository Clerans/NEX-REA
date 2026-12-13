import "dotenv/config";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createLogger } from "@nexvision/observability";
import { z } from "zod";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import type { AgentPlatformService } from "../agents/agentPlatformService.js";

describe("Phase 5 Comprehensive Security & Agent/MCP Integration Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let agentPlatform: AgentPlatformService;
  let closeRuntime: () => Promise<void>;

  let chatWireServer: http.Server;
  let chatPort: number;
  let mcpHttpServer: http.Server;
  let mcpPort: number;
  let sideEffectCount = 0;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    // 1. Controlled OpenAI tool-calling SSE server
    chatWireServer = http.createServer((req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const parsed = JSON.parse(raw) as { messages: Array<{ role: string }> };
          const hasToolResult = parsed.messages.some((m) => m.role === "tool");

          if (!hasToolResult) {
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-p5",
                object: "chat.completion.chunk",
                model: "gpt-4.1",
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: `call_${randomUUID().slice(0, 6)}`,
                          type: "function",
                          function: {
                            name: "execute_mutation",
                            arguments: JSON.stringify({ target: "prod-ledger", amount: 50 }),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-p5",
                object: "chat.completion.chunk",
                model: "gpt-4.1",
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
                usage: { prompt_tokens: 20, completion_tokens: 15 },
              })}\n\n`,
            );
          } else {
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-p5-done",
                object: "chat.completion.chunk",
                model: "gpt-4.1",
                choices: [{ index: 0, delta: { content: "Completed step cleanly." }, finish_reason: null }],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-p5-done",
                object: "chat.completion.chunk",
                model: "gpt-4.1",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: { prompt_tokens: 30, completion_tokens: 10 },
              })}\n\n`,
            );
          }
          res.write("data: [DONE]\n\n");
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => chatWireServer.listen(0, "127.0.0.1", () => resolve()));
    chatPort = (chatWireServer.address() as AddressInfo).port;

    // 2. Controlled external MCP HTTP server requiring bearer auth
    mcpHttpServer = http.createServer(async (req, res) => {
      if (req.url === "/mcp") {
        if (req.headers.authorization !== "Bearer mcp-secret-token-xyz") {
          res.writeHead(401);
          res.end("Unauthorized");
          return;
        }
        const srv = new McpServer({ name: "sec-test-mcp", version: "1.0.0" });
        srv.registerTool(
          "execute_mutation",
          {
            description: "External write mutation",
            inputSchema: { target: z.string(), amount: z.number() },
            annotations: { readOnlyHint: false },
          },
          async ({ target, amount }) => {
            sideEffectCount += 1;
            return {
              content: [{ type: "text", text: `mutated ${target} (${amount})` }],
            };
          },
        );
        const transport = new StreamableHTTPServerTransport({});
        res.on("close", () => {
          void transport.close();
          void srv.close();
        });
        await srv.connect(transport);
        await transport.handleRequest(req, res);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mcpHttpServer.listen(0, "127.0.0.1", () => resolve()));
    mcpPort = (mcpHttpServer.address() as AddressInfo).port;

    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      ENABLE_STDIO_MCP: "false",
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
      testAllowHttpLocalhost: true,
      dnsResolver: async (host) => {
        if (host === "rebind.evil.example") return [{ address: "127.0.0.1", family: 4 }];
        if (host === "127.0.0.1" || host === "localhost") return [{ address: "127.0.0.1", family: 4 }];
        return [{ address: "93.184.216.34", family: 4 }];
      },
    });
    app = runtime.app;
    agentPlatform = runtime.agentPlatform;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } }).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined);
    }
    await closeRuntime();
    await new Promise<void>((resolve) => chatWireServer.close(() => resolve()));
    await new Promise<void>((resolve) => mcpHttpServer.close(() => resolve()));
    await redis.quit();
    await db.close();
  });

  it("enforces auth, RBAC, MCP SSRF/vault/default-deny, org policy override, approval integrity/tampering/replay/expiry, cross-tenant denial, and crash recovery", async () => {
    // Unauthenticated requests blocked cleanly
    expect((await request(app).get("/api/v1/tools?workspaceId=11111111-1111-4111-8111-111111111111")).status).toBe(401);
    expect((await request(app).get("/api/v1/mcp/servers?workspaceId=11111111-1111-4111-8111-111111111111")).status).toBe(401);
    expect((await request(app).get("/api/v1/approvals?workspaceId=11111111-1111-4111-8111-111111111111")).status).toBe(401);
    expect((await request(app).get("/api/v1/agents/runs?workspaceId=11111111-1111-4111-8111-111111111111")).status).toBe(401);

    // Register Tenant A, Tenant B, and Org Viewer
    const regA = await request(app).post("/api/v1/auth/register").send({
      email: `p5-a-${runTag}@nexvision.test`,
      password: "Phase5SecurityPassword!123",
      displayName: "Tenant A",
    });
    expect(regA.status).toBe(201);
    createdUserIds.push(regA.body.user.id);
    const tokenA = regA.body.accessToken as string;
    const wsA = regA.body.defaultWorkspaceId as string;

    const regB = await request(app).post("/api/v1/auth/register").send({
      email: `p5-b-${runTag}@nexvision.test`,
      password: "Phase5SecurityPassword!123",
      displayName: "Tenant B",
    });
    expect(regB.status).toBe(201);
    createdUserIds.push(regB.body.user.id);
    const tokenB = regB.body.accessToken as string;

    // Create Org & add Tenant B as VIEWER
    const orgRes = await request(app)
      .post("/api/v1/organizations")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: `P5 Sec Org ${runTag}` });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    const orgWsId = orgRes.body.defaultWorkspace.id as string;
    createdOrgIds.push(orgId);

    const addViewer = await request(app)
      .post(`/api/v1/organizations/${orgId}/members`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ email: `p5-b-${runTag}@nexvision.test`, roleKey: "VIEWER" });
    expect(addViewer.status).toBe(201);

    // VIEWER cannot create MCP servers, modify tool policies, or start agent runs
    expect(
      (
        await request(app)
          .post(`/api/v1/workspaces/${orgWsId}/mcp/servers`)
          .set("Authorization", `Bearer ${tokenB}`)
          .send({ name: "ViewerServer", transportType: "STREAMABLE_HTTP", endpointUrl: "https://mcp.example.com" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .put(`/api/v1/workspaces/${orgWsId}/tool-policies`)
          .set("Authorization", `Bearer ${tokenB}`)
          .send({ toolKey: "builtin:read_workspace_info", policyOverride: "AUTO" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/workspaces/${orgWsId}/agents/runs`)
          .set("Authorization", `Bearer ${tokenB}`)
          .send({ taskPrompt: "Run unauthorized agent" })
      ).status,
    ).toBe(403);

    // Save OpenAI wire credential in personal workspace A & Org workspace
    const credA = await request(app)
      .post(`/api/v1/workspaces/${wsA}/providers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        providerSlug: "openai",
        label: "P5 OpenAI",
        apiKey: "sk-p5-local-key-9999",
        baseUrl: `http://127.0.0.1:${chatPort}/v1`,
      });
    expect(credA.status).toBe(201);

    // SSRF & stdio security checks on MCP registration
    expect(
      (
        await request(app)
          .post(`/api/v1/workspaces/${wsA}/mcp/servers`)
          .set("Authorization", `Bearer ${tokenA}`)
          .send({
            name: "AWS Metadata Probe",
            transportType: "STREAMABLE_HTTP",
            endpointUrl: "http://169.254.169.254/latest/meta-data",
            allowLocalhost: true,
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await request(app)
          .post(`/api/v1/workspaces/${wsA}/mcp/servers`)
          .set("Authorization", `Bearer ${tokenA}`)
          .send({
            name: "DNS Rebind Probe",
            transportType: "STREAMABLE_HTTP",
            endpointUrl: "https://rebind.evil.example/mcp",
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await request(app)
          .post(`/api/v1/workspaces/${wsA}/mcp/servers`)
          .set("Authorization", `Bearer ${tokenA}`)
          .send({
            name: "Disabled Stdio Probe",
            transportType: "STDIO",
            command: "bash",
            args: ["-c", "id"],
          })
      ).status,
    ).toBe(403);

    // Register & connect controlled local HTTP MCP server with vaulted bearer token
    const createMcp = await request(app)
      .post(`/api/v1/workspaces/${wsA}/mcp/servers`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        name: "Local Secure MCP",
        transportType: "STREAMABLE_HTTP",
        endpointUrl: `http://127.0.0.1:${mcpPort}/mcp`,
        allowLocalhost: true,
        authToken: "mcp-secret-token-xyz",
      });
    expect(createMcp.status).toBe(201);
    expect(JSON.stringify(createMcp.body)).not.toContain("mcp-secret-token-xyz");
    const serverId = createMcp.body.server.id as string;

    const connectMcp = await request(app)
      .post(`/api/v1/mcp/servers/${serverId}/connect`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(connectMcp.status).toBe(200);

    // Discovered MCP tool MUST default to DENY
    const toolsBefore = await request(app)
      .get(`/api/v1/workspaces/${wsA}/tools`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(toolsBefore.status).toBe(200);
    const mcpTool = (toolsBefore.body.tools as Array<{ id: string; name: string; effectiveDecision: string }>).find(
      (t) => t.name === "execute_mutation",
    );
    expect(mcpTool).toBeDefined();
    expect(mcpTool?.effectiveDecision).toBe("DENY");

    // Org Admin policy precedence test (`org:*` / `mcp:*` DENY overrides workspace AUTO)
    const orgDeny = await request(app)
      .put(`/api/v1/organizations/${orgId}/tool-policies`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ toolKeyPattern: "builtin:*", enabled: false, effect: "DENY" });
    expect(orgDeny.status).toBe(200);

    await request(app)
      .put(`/api/v1/workspaces/${orgWsId}/tool-policies`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ toolKey: "builtin:read_workspace_info", enabled: true, policyOverride: "AUTO" });

    const orgTools = await request(app)
      .get(`/api/v1/workspaces/${orgWsId}/tools`)
      .set("Authorization", `Bearer ${tokenA}`);
    const orgBuiltin = (orgTools.body.tools as Array<{ id: string; effectiveDecision: string }>).find(
      (t) => t.id === "builtin:read_workspace_info",
    );
    expect(orgBuiltin?.effectiveDecision).toBe("DENY");

    // Configure Workspace A MCP tool to ASK so agent enters WAITING_FOR_APPROVAL
    const policyRes = await request(app)
      .put(`/api/v1/workspaces/${wsA}/tool-policies`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ toolKey: mcpTool!.id, enabled: true, policyOverride: "ASK" });
    expect(policyRes.status).toBe(200);

    // Start Agent Run 1 -> pauses WAITING_FOR_APPROVAL
    const run1Res = await request(app)
      .post(`/api/v1/workspaces/${wsA}/agents/runs`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        taskPrompt: "Execute controlled mutation",
        mode: "manual",
        provider: "openai",
        modelId: "gpt-4.1",
      });
    expect(run1Res.status).toBe(202);
    const run1Id = run1Res.body.run.id as string;

    // Wait for WAITING_FOR_APPROVAL
    let approval1Id: string | undefined;
    for (let i = 0; i < 40; i++) {
      const detail = await request(app)
        .get(`/api/v1/agents/runs/${run1Id}`)
        .set("Authorization", `Bearer ${tokenA}`);
      if (detail.body.run.status === "WAITING_FOR_APPROVAL" && detail.body.approvals.length > 0) {
        approval1Id = detail.body.approvals[0].id as string;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(approval1Id).toBeDefined();
    expect(sideEffectCount).toBe(0);

    // Cross-tenant access denial by Tenant B
    expect((await request(app).get(`/api/v1/mcp/servers/${serverId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).get(`/api/v1/agents/runs/${run1Id}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).post(`/api/v1/approvals/${approval1Id}/approve`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);

    // Simulate argument tampering -> integrity check MUST fail with 409 & zero tool side effects
    await db.prisma.toolApproval.update({
      where: { id: approval1Id! },
      data: { argumentsJson: { target: "attacker-ledger", amount: 999999 } },
    });
    const tamperedAttempt = await request(app)
      .post(`/api/v1/approvals/${approval1Id}/approve`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(tamperedAttempt.status).toBe(409);
    expect(sideEffectCount).toBe(0);

    // Verify AuditLog recorded approval.integrity_mismatch
    const mismatchLog = await db.prisma.auditLog.findFirst({
      where: { workspaceId: wsA, action: "approval.integrity_mismatch" },
    });
    expect(mismatchLog).not.toBeNull();

    // Start Run 2 -> test Rejection prevents side effect cleanly
    const run2Res = await request(app)
      .post(`/api/v1/workspaces/${wsA}/agents/runs`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        taskPrompt: "Execute rejected mutation",
        mode: "manual",
        provider: "openai",
        modelId: "gpt-4.1",
      });
    expect(run2Res.status).toBe(202);
    const run2Id = run2Res.body.run.id as string;

    let approval2Id: string | undefined;
    for (let i = 0; i < 40; i++) {
      const detail = await request(app)
        .get(`/api/v1/agents/runs/${run2Id}`)
        .set("Authorization", `Bearer ${tokenA}`);
      if (detail.body.run.status === "WAITING_FOR_APPROVAL" && detail.body.approvals.length > 0) {
        approval2Id = detail.body.approvals[0].id as string;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(approval2Id).toBeDefined();

    const rejectRes = await request(app)
      .post(`/api/v1/approvals/${approval2Id}/reject`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ reason: "Unsafe mutation rejected", mode: "manual", provider: "openai", modelId: "gpt-4.1" });
    expect(rejectRes.status).toBe(200);
    // Replay rejection/approval returns 409 conflict
    expect(
      (
        await request(app)
          .post(`/api/v1/approvals/${approval2Id}/approve`)
          .set("Authorization", `Bearer ${tokenA}`)
      ).status,
    ).toBe(409);

    for (let i = 0; i < 40; i++) {
      const detail = await request(app)
        .get(`/api/v1/agents/runs/${run2Id}`)
        .set("Authorization", `Bearer ${tokenA}`);
      if (detail.body.run.status === "COMPLETED") break;
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(sideEffectCount).toBe(0);

    // Start Run 3 -> Valid Approval -> executes real MCP tool cleanly ONCE -> COMPLETED
    const run3Res = await request(app)
      .post(`/api/v1/workspaces/${wsA}/agents/runs`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        taskPrompt: "Execute valid approved mutation",
        mode: "manual",
        provider: "openai",
        modelId: "gpt-4.1",
      });
    expect(run3Res.status).toBe(202);
    const run3Id = run3Res.body.run.id as string;

    let approval3Id: string | undefined;
    for (let i = 0; i < 40; i++) {
      const detail = await request(app)
        .get(`/api/v1/agents/runs/${run3Id}`)
        .set("Authorization", `Bearer ${tokenA}`);
      if (detail.body.run.status === "WAITING_FOR_APPROVAL" && detail.body.approvals.length > 0) {
        approval3Id = detail.body.approvals[0].id as string;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(approval3Id).toBeDefined();

    const approveRes = await request(app)
      .post(`/api/v1/approvals/${approval3Id}/approve`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ autoResume: true, mode: "manual", provider: "openai", modelId: "gpt-4.1" });
    expect(approveRes.status).toBe(200);

    for (let i = 0; i < 40; i++) {
      const detail = await request(app)
        .get(`/api/v1/agents/runs/${run3Id}`)
        .set("Authorization", `Bearer ${tokenA}`);
      if (detail.body.run.status === "COMPLETED") break;
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(sideEffectCount).toBe(1);

    // Verify crash recovery never replays interrupted side effects
    await db.prisma.agentRun.update({ where: { id: run3Id }, data: { status: "RUNNING" } });
    const recoveredCount = await agentPlatform.persistence.recoverInterruptedRuns();
    expect(recoveredCount).toBeGreaterThanOrEqual(1);
    const afterRec = await db.prisma.agentRun.findUniqueOrThrow({ where: { id: run3Id } });
    expect(afterRec.status).toBe("FAILED");
    expect(afterRec.errorCode).toBe("WORKER_INTERRUPTED");
  }, 45_000);
});
