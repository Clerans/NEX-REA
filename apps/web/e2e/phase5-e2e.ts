import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium } from "playwright";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createLogger } from "@nexvision/observability";
import { z } from "zod";
import { loadConfig } from "../../api/src/config/env.js";
import { createPrismaDatabase } from "../../api/src/db/prisma.js";
import { ensureBaselineSeedData } from "../../api/src/db/seed.js";
import { createRedisClient } from "../../api/src/redis/client.js";
import { createAppWithRuntime } from "../../api/src/app.js";

const findFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });

const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // Waiting for Vite server
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
};

async function main() {
  const runTag = randomUUID().slice(0, 8);
  const emailA = `p5-e2e-a-${runTag}@nexvision.test`;
  const emailB = `p5-e2e-b-${runTag}@nexvision.test`;
  const password = "SuperSecurePhase5Password!123";

  let mcpSideEffects = 0;
  let slowMode = false;
  let forceLoop = false;

  // 1. OpenAI-compatible wire server driving realistic multi-step tool calls
  const chatServer = http.createServer((req, res) => {
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const parsed = JSON.parse(raw) as {
          messages: Array<{ role: string; content: unknown; tool_calls?: unknown[] }>;
        };
        const userText = JSON.stringify(
          parsed.messages.filter((m) => m.role === "user").map((m) => m.content),
        );
        const toolResultsCount = parsed.messages.filter((m) => m.role === "tool").length;

        if (slowMode) {
          const t = setTimeout(() => {
            if (!res.writableEnded) {
              res.write(
                `data: ${JSON.stringify({
                  id: "cmpl-slow",
                  object: "chat.completion.chunk",
                  model: "gpt-4.1",
                  choices: [{ index: 0, delta: { content: "Slow done" }, finish_reason: "stop" }],
                })}\n\n`,
              );
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, 8_000);
          req.on("close", () => clearTimeout(t));
          return;
        }

        if (forceLoop) {
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-loop",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_loop_${randomUUID().slice(0, 5)}`,
                        type: "function",
                        function: { name: "read_workspace_info", arguments: "{}" },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-loop",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 15, completion_tokens: 8 },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // Knowledge search task
        if (userText.includes("knowledge vault") && toolResultsCount === 0) {
          const match = /projectId\s*=\s*([a-f0-9-]{36})/i.exec(raw);
          const pid = match?.[1] ?? "";
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-kb",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_kb_1",
                        type: "function",
                        function: {
                          name: "search_project_documents",
                          arguments: JSON.stringify({ projectId: pid, query: "zero trust", limit: 3 }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-kb",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 20, completion_tokens: 10 },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // High-risk MCP task
        if (userText.includes("MCP mutation") && toolResultsCount === 0) {
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-mcp",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_mcp_1",
                        type: "function",
                        function: {
                          name: "execute_mutation",
                          arguments: JSON.stringify({ resource: "billing-ledger", count: 1 }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-mcp",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 20, completion_tokens: 10 },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // Final summary turn after tool execution or rejection
        const lastTool = parsed.messages.filter((m) => m.role === "tool").pop();
        const lastText = typeof lastTool?.content === "string" ? lastTool.content : JSON.stringify(lastTool?.content ?? "");
        const cleanEcho = lastText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const answer = cleanEcho.includes("rejected")
          ? "Confirmed: rejected mutation was NOT executed."
          : `Verified outcome: ${cleanEcho.slice(0, 260)}`;

        res.write(
          `data: ${JSON.stringify({
            id: "cmpl-fin",
            object: "chat.completion.chunk",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: { content: answer } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "cmpl-fin",
            object: "chat.completion.chunk",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 25, completion_tokens: 15 },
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

  // 2. Controlled Streamable HTTP MCP test server
  const mcpServerHttp = http.createServer(async (req, res) => {
    if (req.url === "/mcp") {
      const mcp = new McpServer({ name: "e2e-mcp-srv", version: "1.0.0" });
      mcp.registerTool(
        "execute_mutation",
        {
          description: "High-risk mutation on ledger resource",
          inputSchema: { resource: z.string(), count: z.number() },
          annotations: { readOnlyHint: false },
        },
        async ({ resource, count }) => {
          mcpSideEffects += 1;
          return { content: [{ type: "text", text: `MUTATED:${resource}:${count}` }] };
        },
      );
      const transport = new StreamableHTTPServerTransport({});
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => chatServer.listen(0, "127.0.0.1", () => resolve()));
  await new Promise<void>((resolve) => mcpServerHttp.listen(0, "127.0.0.1", () => resolve()));
  const chatPort = (chatServer.address() as AddressInfo).port;
  const mcpPort = (mcpServerHttp.address() as AddressInfo).port;

  const apiPort = await findFreePort();
  const vitePort = await findFreePort();
  const config = loadConfig({
    ...process.env,
    PORT: String(apiPort),
    APP_ORIGIN: `http://localhost:${vitePort}`,
    LOG_LEVEL: "silent",
    ENABLE_INLINE_WORKER: "true",
    ALLOW_LOCAL_PROVIDER_URLS: "true",
  });
  const logger = createLogger({ level: "silent", environment: "test" });
  const db = createPrismaDatabase(config.databaseUrl);
  const redis = createRedisClient(config.redisUrl, logger);
  await ensureBaselineSeedData(db.prisma);

  const runtime = createAppWithRuntime({
    config,
    prisma: db.prisma,
    redis,
    logger,
    testAllowHttpLocalhost: true,
  });
  const apiServer = runtime.app.listen(apiPort, "127.0.0.1");
  await new Promise<void>((resolve) => apiServer.once("listening", () => resolve()));

  const viteBin = path.resolve("node_modules/vite/bin/vite.js");
  const viteProc = spawn(process.execPath, [viteBin, "--port", String(vitePort), "--strictPort"], {
    cwd: path.resolve("apps/web"),
    env: { ...process.env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` },
    stdio: "ignore",
  });

  const browser = await chromium.launch({ headless: true });
  const createdUserIds: string[] = [];

  try {
    await waitForHttp(`http://localhost:${vitePort}/login`);
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const page = await ctx.newPage();

    // Register User A & save wire OpenAI credential
    await page.goto(`http://localhost:${vitePort}/register`);
    await page.getByLabel(/Full name/i).fill("Phase5 Agent Architect");
    await page.getByLabel(/Work or personal email/i).fill(emailA);
    await page.getByLabel(/Password/i).fill(password);
    await page.getByRole("button", { name: /Create account/i }).click();
    await page.waitForURL(`http://localhost:${vitePort}/`);

    const userA = await db.prisma.user.findUnique({ where: { email: emailA } });
    if (userA) createdUserIds.push(userA.id);

    await page.getByRole("link", { name: "Model Hub", exact: true }).click();
    await page.waitForURL("**/models");
    await page.getByPlaceholder("Production Key").fill("Phase5 OpenAI");
    await page.getByPlaceholder("sk-...").fill("sk-p5-e2e-wire-1234");
    await page.getByPlaceholder("https://api.openai.com/v1").fill(`http://127.0.0.1:${chatPort}/v1`);
    await page.getByRole("button", { name: /Save Provider Credential/i }).click();
    await page.getByText(/Phase5 OpenAI/i).waitFor();

    // Create Project + document for Journey 1 & 3
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.waitForURL("**/projects");
    await page.getByRole("button", { name: /New Project/i }).click();
    await page.getByLabel(/Project Name/i).fill("Agent Zero Trust KB");
    await page.getByRole("button", { name: /Create Project/i }).click();
    await page.waitForURL("**/projects/*");
    const projectId = page.url().split("/projects/")[1]!.split("?")[0]!;

    await page.locator('input[type="file"]').setInputFiles({
      name: "zero-trust.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Zero Trust Spec\n\nAll tool calls require identity + cryptographic approval."),
    });
    await page.getByText("COMPLETED", { exact: true }).first().waitFor({ timeout: 25_000 });

    // Journey 1 & 3 — Built-in knowledge tool via Agent UI
    await page.getByRole("link", { name: "Agents", exact: true }).click();
    await page.waitForURL("**/agents");
    await page.getByLabel("Agent task prompt").fill(`Search knowledge vault with projectId=${projectId}`);
    await page.getByRole("button", { name: /Run Agent Task/i }).click();
    await page.getByText(/COMPLETED/).first().waitFor({ timeout: 20_000 });
    await page.getByText(/Verified outcome:.*zero-trust\.md/i).waitFor({ timeout: 10_000 });

    // Journey 2 — Add MCP Server -> Connect & Discover -> Verify default DENY -> Set ASK
    await page.getByRole("link", { name: "MCP Servers", exact: true }).click();
    await page.waitForURL("**/mcp");
    await page.getByLabel(/Server Name/i).fill("E2E Billing MCP");
    await page.getByLabel(/MCP Endpoint URL/i).fill(`http://127.0.0.1:${mcpPort}/mcp`);
    await page.getByLabel(/Allow loopback HTTP/i).check();
    await page.getByRole("button", { name: /Save MCP Server/i }).click();
    await page.getByText("E2E Billing MCP", { exact: true }).waitFor();

    await page.getByRole("button", { name: /Connect & Discover/i }).click();
    await page.getByText("CONNECTED", { exact: true }).waitFor({ timeout: 10_000 });
    const srvRow = await db.prisma.mcpServer.findFirstOrThrow({ where: { name: "E2E Billing MCP" } });

    await page.getByRole("link", { name: "Tools", exact: true }).click();
    await page.waitForURL("**/tools");
    await page.getByText("execute_mutation", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Set policy ASK for execute_mutation" }).click();
    await page.getByText(/Explicit human approval required/i).first().waitFor({ timeout: 10_000 });

    // Journey 4 — HITL Approval UI triggers exact MCP execution ONCE
    await page.getByRole("link", { name: "Agents", exact: true }).click();
    await page.waitForURL("**/agents");
    await page.getByLabel("Agent task prompt").fill("Perform MCP mutation run 1");
    await page.getByRole("button", { name: /Run Agent Task/i }).click();
    await page.getByText("WAITING_FOR_APPROVAL").first().waitFor({ timeout: 15_000 });
    assert.equal(mcpSideEffects, 0);

    await page.getByRole("link", { name: "Approvals", exact: true }).click();
    await page.waitForURL("**/approvals");
    await page.getByText("billing-ledger").first().waitFor();
    await page.getByRole("button", { name: /Approve Exact Action/i }).first().click();
    await page.getByText(/Action approved & agent resumed/i).waitFor({ timeout: 10_000 });

    await page.getByRole("link", { name: "Agents", exact: true }).click();
    await page.getByText("COMPLETED", { exact: true }).first().waitFor({ timeout: 15_000 });
    assert.equal(mcpSideEffects, 1);

    // Journey 5 — Approval Rejection never triggers tool
    await page.getByLabel("Agent task prompt").fill("Perform MCP mutation rejected run");
    await page.getByRole("button", { name: /Run Agent Task/i }).click();
    await page.getByText("Approval Required: execute_mutation").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: /^Reject$/i }).click();
    await page.getByText(/Confirmed: rejected mutation was NOT executed/i).waitFor({ timeout: 15_000 });
    assert.equal(mcpSideEffects, 1);

    // Journey 6 — Approval tampering rejected by API/UI
    await page.getByLabel("Agent task prompt").fill("Perform MCP mutation tampered run");
    await page.getByRole("button", { name: /Run Agent Task/i }).click();
    await page.getByText("Approval Required: execute_mutation").waitFor({ timeout: 15_000 });

    const pendingApp = await db.prisma.toolApproval.findFirstOrThrow({
      where: { status: "PENDING" },
      orderBy: { createdAt: "desc" },
    });
    await db.prisma.toolApproval.update({
      where: { id: pendingApp.id },
      data: { argumentsJson: { resource: "tampered-vault", count: 999 } },
    });

    await page.getByRole("button", { name: /Approve & Resume/i }).click();
    await page.getByText(/Approval error/i).waitFor({ timeout: 10_000 });
    assert.equal(mcpSideEffects, 1);

    // Journey 7 — Agent budget enforcement (`maxSteps = 1`)
    forceLoop = true;
    await page.getByLabel("Max Steps").fill("1");
    await page.getByLabel("Agent task prompt").fill("Force budget overflow loop");
    await page.getByRole("button", { name: /Run Agent Task/i }).click();
    await page.getByText("BUDGET_EXCEEDED").first().waitFor({ timeout: 15_000 });
    forceLoop = false;

    // Journey 8 — Cross-Tenant Isolation in separate browser context
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageB = await ctxB.newPage();
    await pageB.goto(`http://localhost:${vitePort}/register`);
    await pageB.getByLabel(/Full name/i).fill("Tenant B User");
    await pageB.getByLabel(/Work or personal email/i).fill(emailB);
    await pageB.getByLabel(/Password/i).fill(password);
    await pageB.getByRole("button", { name: /Create account/i }).click();
    await pageB.waitForURL(`http://localhost:${vitePort}/`);
    const userB = await db.prisma.user.findUnique({ where: { email: emailB } });
    if (userB) createdUserIds.push(userB.id);

    const crossStatus = await pageB.evaluate(async (sid) => {
      const r = await fetch(`/api/v1/mcp/servers/${sid}`);
      return r.status;
    }, srvRow.id);
    assert.equal(crossStatus, 403);
    await ctxB.close();

    // Journey 9 — Cancellation
    slowMode = true;
    await page.getByLabel("Max Steps").fill("8");
    await page.getByLabel("Agent task prompt").fill("Long running slow task");
    await page.getByRole("button", { name: /Run Agent Task/i }).click();
    await page.getByRole("button", { name: /Cancel Run/i }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: /Cancel Run/i }).click();
    await page.getByText("CANCELLED").first().waitFor({ timeout: 10_000 });
    slowMode = false;

    // Journey 10 — Crash Recovery without replaying side effects
    const lastRun = await db.prisma.agentRun.findFirstOrThrow({
      where: { createdById: userA!.id },
      orderBy: { createdAt: "desc" },
    });
    await db.prisma.agentRun.update({ where: { id: lastRun.id }, data: { status: "RUNNING" } });
    const recCount = await runtime.agentPlatform.persistence.recoverInterruptedRuns();
    assert.ok(recCount >= 1);
    assert.equal(mcpSideEffects, 1);

    console.log("PHASE5_E2E_SUCCESS: All 10 Phase 5 Playwright journeys passed in Chromium!");
  } catch (err) {
    const allRuns = await db.prisma.agentRun.findMany({
      orderBy: { createdAt: "desc" },
      take: 5,
      include: { approvals: true, toolExecutions: true },
    });
    console.error("E2E_DIAGNOSTIC_RUNS:", JSON.stringify(allRuns, null, 2));
    throw err;
  } finally {
    await browser.close();
    viteProc.kill();
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => chatServer.close(() => resolve()));
    await new Promise<void>((resolve) => mcpServerHttp.close(() => resolve()));

    if (createdUserIds.length > 0) {
      await db.prisma.workspace.deleteMany({ where: { ownerUserId: { in: createdUserIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await redis.del(
      `auth:fail:email:${emailA}`,
      `auth:lock:email:${emailA}`,
      `auth:fail:email:${emailB}`,
      `auth:lock:email:${emailB}`,
      "cb:provider:failures:openai",
      "cb:provider:open_until:openai",
    );
    await runtime.closeRuntime();
    await redis.quit();
    await db.close();
  }
}

main().catch((err) => {
  console.error("PHASE5_E2E_FAILED:", err);
  process.exit(1);
});
