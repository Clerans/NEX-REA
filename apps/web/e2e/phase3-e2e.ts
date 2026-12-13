import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium } from "playwright";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "../../api/src/config/env.js";
import { createPrismaDatabase } from "../../api/src/db/prisma.js";
import { ensureBaselineSeedData } from "../../api/src/db/seed.js";
import { createRedisClient } from "../../api/src/redis/client.js";
import { createAppWithRuntime } from "../../api/src/app.js";

const SCREENSHOT_DIR = path.resolve(
  "C:/Users/micha/.gemini/antigravity/brain/ca894672-6bff-4493-8f28-adb778ff6703/scratch/screenshots",
);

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
      // Wait for Vite startup
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
};

async function main() {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });

  const runTag = randomUUID().slice(0, 8);
  const email = `e2e-${runTag}@nexvision.test`;
  const password = "SuperSecureE2EPassword!123";
  let slowStream = false;

  // 1. Start local OpenAI-compatible SSE test server for real OpenAIAdapter wire testing
  const providerServer = http.createServer((req, res) => {
    if (req.url === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });

        if (slowStream) {
          res.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-slow",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: { content: "Streaming part 1 " }, finish_reason: null }],
            })}\n\n`,
          );
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.write(
                `data: ${JSON.stringify({
                  id: "chatcmpl-slow",
                  object: "chat.completion.chunk",
                  model: "gpt-4.1",
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                  usage: { prompt_tokens: 15, completion_tokens: 8 },
                })}\n\n`,
              );
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, 8000);
          req.on("close", () => clearTimeout(timer));
          return;
        }

        const artifactReply = [
          "Here is your live verified **Security Sandbox Probe** artifact:",
          "",
          `<nvArtifact id="probe-1" type="html" title="Sandbox Isolation Probe">`,
          `<div style="font-family:sans-serif">`,
          `  <h3 id="probe-title">Sandbox Probe</h3>`,
          `  <pre id="probe-out">running...</pre>`,
          `  <script>`,
          `    (async function () {`,
          `      var out = [];`,
          `      out.push("origin=" + window.origin);`,
          `      try { void window.parent.document.title; out.push("parent=LEAK"); } catch (e) { out.push("parent=BLOCKED"); }`,
          `      try { out.push("cookie=" + (document.cookie === "" ? "EMPTY" : "LEAK")); } catch (e) { out.push("cookie=BLOCKED"); }`,
          `      try { void window.localStorage.length; out.push("storage=LEAK"); } catch (e) { out.push("storage=BLOCKED"); }`,
          `      try { await fetch("/api/v1/auth/me"); out.push("network=LEAK"); } catch (e) { out.push("network=BLOCKED"); }`,
          `      document.getElementById("probe-out").textContent = out.join("\\n");`,
          `    })();`,
          `  </script>`,
          `</div>`,
          `</nvArtifact>`,
        ].join("\n");

        const chunks = [artifactReply.slice(0, 60), artifactReply.slice(60)];
        for (const text of chunks) {
          res.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-e2e",
              object: "chat.completion.chunk",
              model: "gpt-4.1",
              choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
            })}\n\n`,
          );
        }
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-e2e",
            object: "chat.completion.chunk",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 42, completion_tokens: 120 },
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

  await new Promise<void>((resolve) => providerServer.listen(0, "127.0.0.1", () => resolve()));
  const providerPort = (providerServer.address() as AddressInfo).port;

  // 2. Start real Express 5 API backed by PostgreSQL & Redis
  const apiPort = await findFreePort();
  const vitePort = await findFreePort();
  const config = loadConfig({
    ...process.env,
    NODE_ENV: "development",
    LOG_LEVEL: "silent",
    APP_ORIGIN: `http://localhost:${vitePort}`,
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

  // 3. Start Vite dev server proxying /api -> live Express API (no shell wrapper so kill() stops Vite cleanly)
  const viteBin = path.resolve("node_modules/vite/bin/vite.js");
  const viteProc = spawn(
    process.execPath,
    [viteBin, "--port", String(vitePort), "--strictPort"],
    {
      cwd: path.resolve("apps/web"),
      env: {
        ...process.env,
        VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
      },
      stdio: "ignore",
    },
  );

  const browser = await chromium.launch({ headless: true });
  let createdUserId: string | null = null;

  try {
    await waitForHttp(`http://localhost:${vitePort}/login`);
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await context.newPage();

    // Journey 1: Unauthenticated redirect + Registration + HTTP-only cookie reload persistence
    await page.goto(`http://localhost:${vitePort}/`);
    await page.waitForURL("**/login");

    await page.getByRole("link", { name: /Create an account/i }).click();
    await page.waitForURL("**/register");
    await page.getByLabel(/Full name/i).fill("Alex E2E Architect");
    await page.getByLabel(/Work or personal email/i).fill(email);
    await page.getByLabel(/Password/i).fill(password);
    await page.getByRole("button", { name: /Create account/i }).click();

    await page.waitForURL(`http://localhost:${vitePort}/`);
    await page.getByText(/How can NEXVISION AI help today\?/i).waitFor();

    // Verify no session credentials stored in localStorage
    const lsSnapshot = await page.evaluate(() => JSON.stringify(window.localStorage));
    assert.ok(!lsSnapshot.includes("refreshToken") && !lsSnapshot.includes("nv_access"), "Must not store tokens in localStorage");

    // Reload page and confirm cookie-backed session restores cleanly
    await page.reload();
    await page.getByText("Alex E2E Architect", { exact: true }).waitFor();

    const dbUser = await db.prisma.user.findUnique({ where: { email } });
    createdUserId = dbUser?.id ?? null;

    // Journey 2: Model Hub - Save encrypted credential pointing to local OpenAI-compatible wire server
    await page.getByRole("link", { name: "Model Hub", exact: true }).click();
    await page.waitForURL("**/models");
    await page.getByPlaceholder("Production Key").fill("E2E OpenAI Local");
    await page.getByPlaceholder("sk-...").fill("sk-e2e-secret-key-9999");
    await page.getByPlaceholder("https://api.openai.com/v1").fill(`http://127.0.0.1:${providerPort}/v1`);
    await page.getByRole("button", { name: /Save Provider Credential/i }).click();
    await page.getByText(/E2E OpenAI Local/i).waitFor();
    await page.getByText(/Available/i).first().waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "model-hub.png"), fullPage: false });

    // Journey 3: Projects + Multipart Document Upload + Citation Search
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.waitForURL("**/projects");
    await page.getByRole("button", { name: /New Project/i }).click();
    await page.getByLabel(/Project Name/i).fill("E2E Security Audit");
    await page.getByLabel(/System Instructions/i).fill("Cite security controls concisely.");
    await page.getByRole("button", { name: /Create Project/i }).click();
    await page.waitForURL("**/projects/*");

    const docFilePath = path.join(SCREENSHOT_DIR, "sample-security-spec.md");
    await fs.writeFile(
      docFilePath,
      "# Security Spec\n\nAll provider secrets use AES-256-GCM envelope encryption and strict SSRF DNS checks.\n",
      "utf8",
    );
    await page.locator('input[type="file"]').setInputFiles(docFilePath);
    await page.getByText("sample-security-spec.md", { exact: true }).waitFor();
    await page.getByText(/^(COMPLETED|READY)$/).first().waitFor({ timeout: 25_000 });

    await page.getByPlaceholder(/Search document chunks/i).fill("envelope encryption");
    await page.getByRole("button", { name: /Search/i }).click();
    await page.getByText(/Chunk #1/i).first().waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "project-detail.png"), fullPage: false });

    // Journey 4: Chat SSE Streaming + Auto Artifact + Browser Sandbox Security Proof
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await page.waitForURL(`http://localhost:${vitePort}/`);

    // Switch to Manual -> GPT-4.1
    await page.getByRole("button", { name: /^Manual$/i }).click();
    await page.getByLabel("Select model").selectOption("openai:gpt-4.1");

    await page.getByLabel("Message prompt").fill("Run the sandbox isolation probe artifact");
    await page.getByRole("button", { name: /Send message/i }).click();

    await page.waitForURL("**/c/*");
    await page.getByTestId("artifact-workspace").waitFor();
    const frame = page.frameLocator('[data-testid="artifact-sandbox-frame"]');
    await frame.locator("#probe-out").waitFor();

    const probeText = await frame.locator("#probe-out").innerText();
    assert.ok(probeText.includes("parent=BLOCKED"), `Expected parent=BLOCKED, got: ${probeText}`);
    assert.ok(
      probeText.includes("cookie=BLOCKED") || probeText.includes("cookie=EMPTY"),
      `Expected cookie blocked/empty, got: ${probeText}`,
    );
    assert.ok(probeText.includes("storage=BLOCKED"), `Expected storage=BLOCKED, got: ${probeText}`);
    assert.ok(probeText.includes("network=BLOCKED"), `Expected network=BLOCKED, got: ${probeText}`);

    // Capture Light Theme Desktop screenshot with side-by-side Chat + Sandboxed Artifact
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "chat-artifact-light.png"),
      fullPage: false,
    });

    // Save edited v2 of Artifact and verify History tab shows v1 & v2
    await page.getByRole("button", { name: /Source & Edit/i }).click();
    const editor = page.getByLabel("Artifact source editor");
    const existingCode = await editor.inputValue();
    await editor.fill(existingCode.replace("Sandbox Probe", "Sandbox Probe v2"));
    await page.getByRole("button", { name: /Save New Version/i }).click();
    await page.getByText("v2").first().waitFor();

    // Switch to Dark Theme and capture screenshot
    await page.getByRole("button", { name: /Switch to dark theme/i }).click();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "chat-artifact-dark.png"),
      fullPage: false,
    });

    // Journey 5: Test Stop Generation Cancellation on slow stream
    slowStream = true;
    await page.getByLabel("Message prompt").fill("Slow generation test");
    await page.getByRole("button", { name: /Send message/i }).click();
    await page.getByRole("button", { name: /Stop generation/i }).waitFor();
    await page.getByText("Streaming part 1").waitFor();
    await page.getByRole("button", { name: /Stop generation/i }).click();
    await page.getByText("Stopped", { exact: true }).first().waitFor();
    slowStream = false;

    // Journey 6: Usage & Cost Metering page verification
    await page.getByRole("link", { name: "Usage", exact: true }).click();
    await page.waitForURL("**/usage");
    await page.getByText("openai", { exact: true }).first().waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "usage-page.png"), fullPage: false });

    // Responsive Mobile Viewport check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: /Open navigation menu/i }).click();
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await page.waitForURL(`http://localhost:${vitePort}/`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile-chat.png"), fullPage: false });

    console.log("PLAYWRIGHT_E2E_SUCCESS: All 6 full-stack journeys + browser sandbox proofs passed.");
  } finally {
    await browser.close();
    viteProc.kill();
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => providerServer.close(() => resolve()));

    if (createdUserId) {
      await db.prisma.billingUsageRecord.deleteMany({ where: { userId: createdUserId } });
      await db.prisma.workspace.deleteMany({ where: { ownerUserId: createdUserId } });
      await db.prisma.user.deleteMany({ where: { id: createdUserId } });
    }
    await redis.del(`auth:fail:email:${email}`, `auth:lock:email:${email}`, "cb:provider:failures:openai", "cb:provider:open_until:openai");
    await runtime.closeRuntime();
    await redis.quit();
    await db.close();
  }
}

main().catch((err) => {
  console.error("PLAYWRIGHT_E2E_FAILED:", err);
  process.exit(1);
});
