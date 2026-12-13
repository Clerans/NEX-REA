import "dotenv/config";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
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

const waitForDocumentStatus = async (
  agent: ReturnType<typeof request.agent>,
  documentId: string,
  timeoutMs = 8_000,
) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await agent.get(`/api/v1/documents/${documentId}/status`);
    if (res.status === 200) {
      const st = res.body.status.status as string;
      if (st === "COMPLETED" || st === "READY" || st === "FAILED") {
        return res.body;
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for document ${documentId}`);
};

const buildPdfBuffer = (lines: string[]): Buffer => {
  const stream = lines
    .map((l, idx) => `BT /F1 12 Tf 50 ${720 - idx * 18} Td (${l}) Tj ET`)
    .join("\n");
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj\n",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    `5 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj\n`,
  ];
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(Buffer.byteLength(out));
    out += o;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
};

const buildDocxBuffer = async (text: string): Promise<Buffer> => {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-package.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
};

describe("Phase 3 API integration (Projects RBAC + Documents + Artifacts)", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const runTag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent" });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    redis = createRedisClient(config.redisUrl, logger);
    await ensureBaselineSeedData(db.prisma);
    const runtime = createAppWithRuntime({ config, prisma: db.prisma, redis, logger });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
    }
    if (createdUserIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { createdById: { in: createdUserIds } } });
      await db.prisma.workspace.deleteMany({ where: { ownerUserId: { in: createdUserIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  it("enforces project-level RBAC, processes multipart documents with citations, and versions sandboxed artifacts", async () => {
    // 1. Register Owner + Member using cookie agent
    const ownerAgent = request.agent(app);
    const ownerEmail = `p3-owner-${runTag}@nexvision.test`;
    const regOwner = await ownerAgent.post("/api/v1/auth/register").send({
      email: ownerEmail,
      password: "SuperSecurePassword!123",
      displayName: "Phase3 Owner",
    });
    expect(regOwner.status).toBe(201);
    createdUserIds.push(regOwner.body.user.id);

    // Cookie-based /auth/me works automatically
    const meRes = await ownerAgent.get("/api/v1/auth/me");
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe(ownerEmail);

    const memberAgent = request.agent(app);
    const memberEmail = `p3-member-${runTag}@nexvision.test`;
    const regMember = await memberAgent.post("/api/v1/auth/register").send({
      email: memberEmail,
      password: "SuperSecurePassword!123",
      displayName: "Phase3 Viewer",
    });
    expect(regMember.status).toBe(201);
    createdUserIds.push(regMember.body.user.id);

    const outsiderAgent = request.agent(app);
    const regOutsider = await outsiderAgent.post("/api/v1/auth/register").send({
      email: `p3-outsider-${runTag}@nexvision.test`,
      password: "SuperSecurePassword!123",
      displayName: "Outsider",
    });
    expect(regOutsider.status).toBe(201);
    createdUserIds.push(regOutsider.body.user.id);

    // 2. Owner creates Organization + Org Workspace + invites member as MEMBER
    const orgRes = await ownerAgent
      .post("/api/v1/organizations")
      .send({ name: `Phase3 Org ${runTag}` });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    const orgWorkspaceId = orgRes.body.defaultWorkspace.id as string;
    createdOrgIds.push(orgId);

    const addOrgMem = await ownerAgent
      .post(`/api/v1/organizations/${orgId}/members`)
      .send({ email: memberEmail, roleKey: "MEMBER" });
    expect(addOrgMem.status).toBe(201);

    // 3. Owner creates Project with instructions
    const projRes = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/projects`)
      .send({
        name: "Security Architecture",
        description: "Threat modeling & CSP audit",
        instructions: "Always cite security controls.",
      });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.project.id as string;

    // Assign member as explicit VIEWER on this project
    const assignViewer = await ownerAgent
      .post(`/api/v1/projects/${projectId}/members`)
      .send({ email: memberEmail, role: "VIEWER" });
    expect(assignViewer.status).toBe(201);

    // VIEWER can read project
    const viewerRead = await memberAgent.get(`/api/v1/projects/${projectId}`);
    expect(viewerRead.status).toBe(200);
    expect(viewerRead.body.access.canWrite).toBe(false);

    // VIEWER cannot mutate, create conversation, upload document, or delete project
    const viewerPatch = await memberAgent
      .patch(`/api/v1/projects/${projectId}`)
      .send({ name: "Hijacked" });
    expect(viewerPatch.status).toBe(403);

    const viewerConv = await memberAgent
      .post(`/api/v1/projects/${projectId}/conversations`)
      .send({ title: "Unauthorized Thread" });
    expect(viewerConv.status).toBe(403);

    const viewerUpload = await memberAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/documents`)
      .field("projectId", projectId)
      .attach("file", Buffer.from("hack"), "notes.txt");
    expect(viewerUpload.status).toBe(403);

    // Outsider cannot read project at all
    const outsiderRead = await outsiderAgent.get(`/api/v1/projects/${projectId}`);
    expect(outsiderRead.status).toBe(403);

    // 4. Owner uploads valid Markdown, PDF, and DOCX documents + tests unsupported/spoofed binary rejection
    const badUpload = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/documents`)
      .field("projectId", projectId)
      .attach("file", Buffer.from("plain text pretending to be pdf"), "fake.pdf");
    expect(badUpload.status).toBe(400);
    expect(badUpload.body.error.code).toBe("VALIDATION_ERROR");

    const mdContent = [
      "# Security Architecture",
      "",
      "NEXVISION enforces AES-256-GCM envelope encryption for provider API keys and strict CSP connect-src 'none' inside artifact sandboxes.",
    ].join("\n");
    const uploadRes = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/documents`)
      .field("projectId", projectId)
      .attach("file", Buffer.from(mdContent, "utf8"), "architecture.md");
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.body.document.status).toBe("QUEUED");
    const docId = uploadRes.body.document.id as string;

    const mdStatus = await waitForDocumentStatus(ownerAgent, docId);
    expect(mdStatus.status.status).toBe("COMPLETED");
    expect(mdStatus.status.chunkCount).toBeGreaterThanOrEqual(1);

    // Upload real PDF + verify page-aware extraction via BullMQ worker
    const pdfRes = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/documents`)
      .field("projectId", projectId)
      .attach("file", buildPdfBuffer(["PDF retrieval page citation token."]), "guide.pdf");
    expect(pdfRes.status).toBe(201);
    const pdfStatus = await waitForDocumentStatus(ownerAgent, pdfRes.body.document.id as string);
    expect(pdfStatus.status.status).toBe("COMPLETED");
    expect(pdfStatus.status.pageCount).toBe(1);

    // Upload real DOCX + verify extraction + reprocessing
    const docxRes = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/documents`)
      .field("projectId", projectId)
      .attach(
        "file",
        await buildDocxBuffer("DOCX semantic specification paragraph."),
        "spec.docx",
      );
    expect(docxRes.status).toBe(201);
    const docxId = docxRes.body.document.id as string;
    const docxStatus = await waitForDocumentStatus(ownerAgent, docxId);
    expect(docxStatus.status.status).toBe("COMPLETED");

    const reprocessRes = await ownerAgent.post(`/api/v1/documents/${docxId}/reprocess`);
    expect(reprocessRes.status).toBe(202);
    const docxStatus2 = await waitForDocumentStatus(ownerAgent, docxId);
    expect(docxStatus2.status.status).toBe("COMPLETED");
    expect(docxStatus2.status.processingAttempt).toBe(2);

    const searchRes = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/documents/search`)
      .send({ query: "envelope encryption", projectId });
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.citations.length).toBeGreaterThanOrEqual(1);
    expect(searchRes.body.citations[0].filename).toBe("architecture.md");

    // 5. Project Conversation creation inherits project instructions
    const projConvRes = await ownerAgent
      .post(`/api/v1/projects/${projectId}/conversations`)
      .send({ title: "Audit Thread" });
    expect(projConvRes.status).toBe(201);
    expect(projConvRes.body.conversation.projectId).toBe(projectId);
    expect(projConvRes.body.conversation.systemPrompt).toBe("Always cite security controls.");

    // 6. Artifacts creation, versioning, and isolated preview response headers
    const artRes = await ownerAgent
      .post(`/api/v1/workspaces/${orgWorkspaceId}/artifacts`)
      .send({
        kind: "HTML",
        title: "Security Scorecard",
        language: "html",
        projectId,
        conversationId: projConvRes.body.conversation.id,
        content: "<main><h1>Score: 100</h1></main>",
      });
    expect(artRes.status).toBe(201);
    const artifactId = artRes.body.artifact.id as string;

    const ver2Res = await ownerAgent
      .post(`/api/v1/artifacts/${artifactId}/versions`)
      .send({
        content: "<main><h1>Score: 100 (Verified)</h1></main>",
        changeSummary: "Added verified badge",
      });
    expect(ver2Res.status).toBe(201);
    expect(ver2Res.body.artifact.latestVersionNumber).toBe(2);

    const previewRes = await ownerAgent.get(`/api/v1/artifacts/${artifactId}/versions/2/preview`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers["content-security-policy"]).toContain("connect-src 'none'");
    expect(previewRes.headers["content-security-policy"]).toContain("sandbox allow-scripts");
    expect(previewRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(previewRes.text).toContain("Score: 100 (Verified)");

    // Cleanup uploaded document explicitly
    const delDoc = await ownerAgent.delete(`/api/v1/documents/${docId}`);
    expect(delDoc.status).toBe(204);
  }, 20_000);
});
