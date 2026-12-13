import "dotenv/config";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import { evaluateRetrievalSuite } from "@nexvision/knowledge";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import type { Express } from "express";
import type { Redis } from "ioredis";

/** Produce a deterministic 1536-dim vector aligned along a topic basis for pgvector HNSW verification. */
function makeTopicVector1536(text: string): number[] {
  const lower = text.toLowerCase();
  const vec = new Array<number>(1536).fill(0);
  // Topic 0: cryptography / vault / encryption / secret / security / rotation
  const secScore =
    /crypt|aes|gcm|vault|key|secret|encrypt|rotat|ssrf|sandbox/.test(lower) ? 1.0 : 0.05;
  // Topic 1: docker / nginx / deployment / container / kubernetes / sse proxy
  const infraScore =
    /docker|nginx|container|deploy|proxy|buffering|compose|health/.test(lower) ? 1.0 : 0.05;
  // Topic 2: billing / metering / pico / cost / token / usage
  const billingScore =
    /bill|meter|pico|cost|usd|token|ledger|pricing/.test(lower) ? 1.0 : 0.05;

  vec[0] = secScore;
  vec[1] = infraScore;
  vec[2] = billingScore;
  return vec;
}

const waitForCompleted = async (
  agent: ReturnType<typeof request.agent>,
  docId: string,
): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    const res = await agent.get(`/api/v1/documents/${docId}/status`);
    if (res.status === 200 && res.body.status.status === "COMPLETED") return;
    if (res.status === 200 && res.body.status.status === "FAILED") {
      throw new Error(`Document failed: ${res.body.status.errorMessage}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timeout waiting for ${docId}`);
};

describe("Phase 4 Stage 2 Hybrid Retrieval (PostgreSQL FTS + pgvector HNSW + RRF)", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;
  let embServer: http.Server;
  let embPort: number;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const runTag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    embServer = http.createServer((req, res) => {
      if (req.url === "/v1/embeddings" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          const parsed = JSON.parse(raw) as { input: string[]; model: string };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: parsed.model || "text-embedding-3-small",
              data: parsed.input.map((txt, index) => ({
                index,
                embedding: makeTopicVector1536(txt),
              })),
              usage: { prompt_tokens: parsed.input.length * 10 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => embServer.listen(0, "127.0.0.1", () => resolve()));
    embPort = (embServer.address() as AddressInfo).port;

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
      await db.prisma.organization.deleteMany({ where: { createdById: { in: createdUserIds } } });
      await db.prisma.workspace.deleteMany({ where: { ownerUserId: { in: createdUserIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await new Promise<void>((resolve) => embServer.close(() => resolve()));
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  it("indexes 1536-dim pgvector embeddings, runs FTS+pgvector RRF hybrid search, enforces isolation, and evaluates metrics", async () => {
    const agentA = request.agent(app);
    const regA = await agentA.post("/api/v1/auth/register").send({
      email: `p4-ret-a-${runTag}@nexvision.test`,
      password: "SuperSecurePassword!123",
      displayName: "Retrieval User A",
    });
    expect(regA.status).toBe(201);
    createdUserIds.push(regA.body.user.id);
    const wsA = regA.body.defaultWorkspaceId as string;

    const agentB = request.agent(app);
    const regB = await agentB.post("/api/v1/auth/register").send({
      email: `p4-ret-b-${runTag}@nexvision.test`,
      password: "SuperSecurePassword!123",
      displayName: "Retrieval User B",
    });
    expect(regB.status).toBe(201);
    createdUserIds.push(regB.body.user.id);
    const wsB = regB.body.defaultWorkspaceId as string;

    // Store encrypted OpenAI provider pointing at test embedding server
    const credRes = await agentA.post(`/api/v1/workspaces/${wsA}/providers`).send({
      providerSlug: "openai",
      label: "Test Embeddings",
      apiKey: "sk-test-embed-vault-1234",
      baseUrl: `http://127.0.0.1:${embPort}/v1`,
    });
    expect(credRes.status).toBe(201);

    const projRes = await agentA.post(`/api/v1/workspaces/${wsA}/projects`).send({
      name: "Hybrid Retrieval Corpus",
    });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.project.id as string;

    const docsInput = [
      {
        filename: "vault-crypto.md",
        content: "# Key Vault\n\nEnvelope AES-256-GCM protects provider secrets using DEK and KEK key rotation.",
      },
      {
        filename: "deployment-proxy.md",
        content: "# Production Deployment\n\nNginx container disables proxy buffering for SSE streams alongside Docker healthchecks.",
      },
      {
        filename: "billing-metering.md",
        content: "# Usage Ledger\n\nAll token consumption records use immutable fixed-precision pico-USD rows.",
      },
    ];

    const docIdByName = new Map<string, string>();
    for (const d of docsInput) {
      const up = await agentA
        .post(`/api/v1/workspaces/${wsA}/documents`)
        .field("projectId", projectId)
        .attach("file", Buffer.from(d.content, "utf8"), d.filename);
      expect(up.status).toBe(201);
      const id = up.body.document.id as string;
      docIdByName.set(d.filename, id);
      await waitForCompleted(agentA, id);
    }

    // Semantic query WITHOUT exact keywords ("AES-256-GCM"): "safeguarding confidential sandboxed credentials"
    const semRes = await agentA.post(`/api/v1/workspaces/${wsA}/documents/search`).send({
      query: "safeguarding confidential sandboxed credentials",
      projectId,
      limit: 3,
    });
    expect(semRes.status).toBe(200);
    expect(semRes.body.retrievalMode).toBe("hybrid");
    expect(semRes.body.dimensions).toBe(1536);
    expect(semRes.body.citations[0].filename).toBe("vault-crypto.md");
    expect(semRes.body.citations[0].semanticSimilarity).toBeGreaterThan(0.8);

    // Cross-tenant isolation: User B cannot search User A's workspace or project
    const crossWsSearch = await agentB.post(`/api/v1/workspaces/${wsA}/documents/search`).send({
      query: "AES-256-GCM",
    });
    expect(crossWsSearch.status).toBe(403);

    const crossWsDocs = await agentB.post(`/api/v1/workspaces/${wsB}/documents/search`).send({
      query: "AES-256-GCM",
    });
    expect(crossWsDocs.status).toBe(200);
    expect(crossWsDocs.body.citations).toHaveLength(0);

    // Run formal Retrieval Evaluation Suite
    const evalReport = await evaluateRetrievalSuite({
      k: 1,
      cases: [
        {
          queryId: "eval-crypto",
          query: "How does key rotation protect secrets?",
          expectedDocumentIds: [docIdByName.get("vault-crypto.md")!],
        },
        {
          queryId: "eval-proxy",
          query: "Nginx SSE buffering settings for Docker",
          expectedDocumentIds: [docIdByName.get("deployment-proxy.md")!],
        },
        {
          queryId: "eval-billing",
          query: "Immutable pico-USD cost ledger",
          expectedDocumentIds: [docIdByName.get("billing-metering.md")!],
        },
      ],
      runSearch: async (query, limit) => {
        const res = await agentA
          .post(`/api/v1/workspaces/${wsA}/documents/search`)
          .send({ query, projectId, limit });
        return res.body.citations as Array<{ documentId: string }>;
      },
    });

    expect(evalReport.recallAtK).toBe(1);
    expect(evalReport.precisionAtK).toBe(1);
    expect(evalReport.meanReciprocalRank).toBe(1);
    expect(evalReport.averageLatencyMs).toBeGreaterThan(0);

    // Test reindex endpoint
    const reindex = await agentA.post(`/api/v1/workspaces/${wsA}/documents/reindex`).send({ projectId });
    expect(reindex.status).toBe(200);
    expect(reindex.body.documentsReindexed).toBe(3);
    expect(reindex.body.embeddingModel).toBe("text-embedding-3-small");
  }, 20_000);
});
