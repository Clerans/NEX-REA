import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import JSZip from "jszip";
import { chromium } from "playwright";
import { createLogger } from "@nexvision/observability";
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
      // Wait for Vite startup
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
};

function buildMinimalPdf(textLines: readonly string[]): Buffer {
  const escaped = textLines
    .map((line, i) => `BT /F1 12 Tf 50 ${740 - i * 18} Td (${line.replace(/[()\\]/g, "\\$&")}) Tj ET`)
    .join("\n");
  const objects: string[] = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj\n",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    `5 0 obj << /Length ${Buffer.byteLength(escaped, "utf8")} >> stream\n${escaped}\nendstream endobj\n`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}

async function buildMinimalDocx(bodyXml: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`,
  );
  zip.file(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>DOCX Engineering Manual</dc:title>
      <dc:creator>NEXVISION AI</dc:creator>
    </cp:coreProperties>`,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function deterministicEmbedding1536(text: string): number[] {
  const lower = text.toLowerCase();
  const vec = new Array<number>(1536).fill(0);
  vec[0] = lower.includes("pgvector") || lower.includes("vector") || lower.includes("index") ? 0.98 : 0.1;
  vec[1] = lower.includes("retention") || lower.includes("audit") || lower.includes("docx") ? 0.98 : 0.1;
  vec[2] = 0.05;
  const norm = Math.hypot(...vec) || 1;
  return vec.map((v) => v / norm);
}

async function main() {
  const runTag = randomUUID().slice(0, 8);
  const emailA = `p4-e2e-a-${runTag}@nexvision.test`;
  const emailB = `p4-e2e-b-${runTag}@nexvision.test`;
  const password = "SuperSecurePhase4Password!123";
  const capturedChatBodies: string[] = [];

  // OpenAI-compatible wire server for both /v1/embeddings and /v1/chat/completions
  const providerServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url === "/v1/embeddings" && req.method === "POST") {
        const parsed = JSON.parse(raw) as { input: string | string[] };
        const inputs = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            model: "text-embedding-3-small",
            data: inputs.map((item, idx) => ({
              object: "embedding",
              index: idx,
              embedding: deterministicEmbedding1536(String(item)),
            })),
            usage: { prompt_tokens: 12, total_tokens: 12 },
          }),
        );
        return;
      }

      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        capturedChatBodies.push(raw);
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-p4",
            object: "chat.completion.chunk",
            model: "gpt-4.1",
            choices: [
              {
                index: 0,
                delta: { content: "Answer grounded in project knowledge, hybrid retrieval, and approved memory." },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-p4",
            object: "chat.completion.chunk",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 40, completion_tokens: 12 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, "127.0.0.1", () => resolve()));
  const providerPort = (providerServer.address() as AddressInfo).port;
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
    const contextA = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await contextA.newPage();

    // Register User A & save wire OpenAI credential (enables embeddings + chat)
    await page.goto(`http://localhost:${vitePort}/register`);
    await page.getByLabel(/Full name/i).fill("Phase4 Architect A");
    await page.getByLabel(/Work or personal email/i).fill(emailA);
    await page.getByLabel(/Password/i).fill(password);
    await page.getByRole("button", { name: /Create account/i }).click();
    await page.waitForURL(`${vitePort === 80 ? `http://localhost` : `http://localhost:${vitePort}`}/`);

    const userA = await db.prisma.user.findUnique({ where: { email: emailA } });
    if (userA) createdUserIds.push(userA.id);

    await page.getByRole("link", { name: "Model Hub", exact: true }).click();
    await page.waitForURL("**/models");
    await page.getByPlaceholder("Production Key").fill("Phase4 OpenAI Local");
    await page.getByPlaceholder("sk-...").fill("sk-phase4-local-wire-1234");
    await page.getByPlaceholder("https://api.openai.com/v1").fill(`http://127.0.0.1:${providerPort}/v1`);
    await page.getByRole("button", { name: /Save Provider Credential/i }).click();
    await page.getByText(/Phase4 OpenAI Local/i).waitFor();

    // Create Project
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.waitForURL("**/projects");
    await page.getByRole("button", { name: /New Project/i }).click();
    await page.getByLabel(/Project Name/i).fill("Phase4 Knowledge Vault");
    await page.getByLabel(/System Instructions/i).fill("Follow Phase 4 verification rules strictly.");
    await page.getByRole("button", { name: /Create Project/i }).click();
    await page.waitForURL("**/projects/*");
    const projectUrl = page.url();
    const projectId = projectUrl.split("/projects/")[1]!.split("?")[0]!;

    // Journey 1 — PDF binary upload + page-aware async extraction + status COMPLETED + citation search
    const pdfBuffer = buildMinimalPdf([
      "Phase 4 PDF Intelligence Specification",
      "Pgvector HNSW cosine similarity accelerates semantic retrieval latency.",
    ]);
    await page.locator('input[type="file"]').setInputFiles({
      name: "vector-architecture.pdf",
      mimeType: "application/pdf",
      buffer: pdfBuffer,
    });
    await page.getByText("vector-architecture.pdf", { exact: true }).waitFor();
    await page.getByText("COMPLETED", { exact: true }).first().waitFor({ timeout: 25_000 });

    // Journey 2 — DOCX upload + OOXML table/heading extraction + search
    const docxBuffer = await buildMinimalDocx(
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Audit Retention Policy</w:t></w:r></w:p>
       <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Control Area</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Seven Year Immutable Ledger</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    );
    await page.locator('input[type="file"]').setInputFiles({
      name: "compliance-manual.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: docxBuffer,
    });
    await page.getByText("compliance-manual.docx", { exact: true }).waitFor();
    await page.getByText(/Processed "compliance-manual.docx"/i).waitFor({ timeout: 25_000 });

    // Journey 3 — Hybrid search across both PDF and DOCX documents + open citation modal
    await page.getByPlaceholder(/Search document chunks/i).fill("Pgvector HNSW semantic");
    await page.getByRole("button", { name: /^Search$/i }).click();
    const pdfCitationBtn = page.getByRole("button", { name: /vector-architecture\.pdf · Chunk #1 · Page 1/i }).first();
    await pdfCitationBtn.waitFor({ timeout: 10_000 });
    await pdfCitationBtn.click();
    await page.getByText(/1 page\(s\)/i).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape");

    await page.getByPlaceholder(/Search document chunks/i).fill("Seven Year Immutable Ledger");
    await page.getByRole("button", { name: /^Search$/i }).click();
    await page.getByRole("button", { name: /compliance-manual\.docx · Chunk #1/i }).first().waitFor({ timeout: 10_000 });

    // Journey 4 — Project Memory creation -> conversation injection -> deletion stops injection
    await page.getByPlaceholder(/Memory title/i).fill("Active Compliance Framework");
    await page.getByPlaceholder(/Concise project knowledge/i).fill("Preferred compliance standard is SOC2 Type II.");
    await page.getByRole("button", { name: /Add Memory/i }).click();
    await page.getByText("Active Compliance Framework", { exact: true }).waitFor();

    await page.getByRole("button", { name: /Start Project Chat/i }).click();
    await page.waitForURL("**/c/*");
    await page.getByRole("button", { name: /^Manual$/i }).click();
    await page.getByLabel("Select model").selectOption("openai:gpt-4.1");

    await page.getByLabel("Message prompt").fill("Summarize semantic vector architecture and compliance policy");
    await page.getByRole("button", { name: /Send message/i }).click();
    await page.getByText(/Answer grounded in project knowledge/i).waitFor({ timeout: 15_000 });
    assert.ok(
      capturedChatBodies.some((body) => body.includes("SOC2 Type II")),
      "Approved project memory must be injected into upstream project conversation",
    );

    // Return to project, delete the memory, verify subsequent turn excludes it
    await page.goto(projectUrl, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Delete memory Active Compliance Framework" }).click();
    await page.getByText(/No project memory entries yet\./i).waitFor({ timeout: 10_000 });

    await page.getByRole("button", { name: /Start Project Chat/i }).click();
    await page.waitForURL("**/c/*");
    await page.getByRole("button", { name: /^Manual$/i }).click();
    await page.getByLabel("Select model").selectOption("openai:gpt-4.1");

    const bodiesBeforeDeleteTurn = capturedChatBodies.length;
    await page.getByLabel("Message prompt").fill("Follow up after deleting memory");
    await page.getByRole("button", { name: /Send message/i }).click();
    await page.getByText(/Answer grounded in project knowledge/i).first().waitFor({ timeout: 15_000 });
    const latestBody = capturedChatBodies.slice(bodiesBeforeDeleteTurn).join("\n");
    assert.ok(!latestBody.includes("SOC2 Type II"), "Deleted memory must no longer be retrieved or injected");

    // Journey 5 — Separate Workspace Tenant Isolation inside Browser Context B
    const contextB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageB = await contextB.newPage();
    await pageB.goto(`http://localhost:${vitePort}/register`);
    await pageB.getByLabel(/Full name/i).fill("Tenant B Intruder");
    await pageB.getByLabel(/Work or personal email/i).fill(emailB);
    await pageB.getByLabel(/Password/i).fill(password);
    await pageB.getByRole("button", { name: /Create account/i }).click();
    await pageB.waitForURL(`http://localhost:${vitePort}/`);

    const userB = await db.prisma.user.findUnique({ where: { email: emailB } });
    if (userB) createdUserIds.push(userB.id);

    await pageB.goto(`http://localhost:${vitePort}/projects/${projectId}`, { waitUntil: "networkidle" });
    await pageB.getByText(/access was denied by backend policy/i).waitFor({ timeout: 10_000 });
    await contextB.close();

    // Journey 6 — Artifact Security: Oversized Payload Rejection & Sandbox Restrictions
    await page.getByRole("link", { name: "Artifacts", exact: true }).click();
    await page.waitForURL("**/artifacts");
    const wsId = userA
      ? (await db.prisma.workspace.findFirst({ where: { ownerUserId: userA.id } }))?.id
      : undefined;
    assert.ok(wsId);

    // Oversized artifact (>512 KB) rejected cleanly by backend policy
    const oversizedStatus = await page.evaluate(async ({ wid }) => {
      const res = await fetch(`/api/v1/workspaces/${wid}/artifacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "HTML",
          title: "Oversized Widget",
          content: "<div>" + "A".repeat(600_000) + "</div>",
        }),
      });
      return res.status;
    }, { wid: wsId });
    assert.equal(oversizedStatus, 400);

    // Valid malicious-probe artifact renders inside sandboxed opaque origin blocking parent/storage/network
    const createdProbe = await page.evaluate(async ({ wid }) => {
      const res = await fetch(`/api/v1/workspaces/${wid}/artifacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "HTML",
          title: "Phase4 Security Probe",
          content: `<div id="p4-probe"><script>
            (function() {
              var checks = [];
              checks.push("origin=" + window.origin);
              try { var _d = window.parent.document; checks.push("parent=OPEN"); } catch (e) { checks.push("parent=BLOCKED"); }
              try { localStorage.setItem("x", "1"); checks.push("storage=OPEN"); } catch (e) { checks.push("storage=BLOCKED"); }
              document.getElementById("p4-probe").innerText = checks.join("|");
            })();
          </script></div>`,
        }),
      });
      return res.status;
    }, { wid: wsId });
    assert.equal(createdProbe, 201);

    await page.reload({ waitUntil: "networkidle" });
    await page.getByText("Phase4 Security Probe").click();
    await page.getByTestId("artifact-workspace").waitFor();
    const frame = page.frameLocator('[data-testid="artifact-sandbox-frame"]');
    await frame.locator("#p4-probe").waitFor({ timeout: 10_000 });
    const probeResult = await frame.locator("#p4-probe").innerText();
    assert.ok(probeResult.includes("parent=BLOCKED"), `Expected parent=BLOCKED, got ${probeResult}`);
    assert.ok(probeResult.includes("storage=BLOCKED"), `Expected storage=BLOCKED, got ${probeResult}`);

    console.log("PHASE4_E2E_SUCCESS: Journeys 1-6 verified cleanly in Chromium against live Express/PGVector/Redis/BullMQ.");
  } finally {
    await browser.close();
    viteProc.kill();
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => providerServer.close(() => resolve()));

    if (createdUserIds.length > 0) {
      await db.prisma.billingUsageRecord.deleteMany({ where: { userId: { in: createdUserIds } } });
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
  console.error("PHASE4_E2E_FAILED:", err);
  process.exit(1);
});
