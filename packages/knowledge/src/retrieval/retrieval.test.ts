import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  computeReciprocalRankFusion,
  evaluateRetrievalSuite,
  formatPgVectorLiteral,
  normalizeL2,
  OpenAIEmbeddingProvider,
  type RetrievalCandidateItem,
} from "../index.js";

describe("@nexvision/knowledge Hybrid Retrieval & Embeddings", () => {
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/v1/embeddings" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          const parsed = JSON.parse(raw) as { input: string[]; model: string };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: parsed.model,
              data: parsed.input.map((_, index) => ({
                index,
                embedding: [3, 4, 0], // unnormalized 3-4-5 triangle -> should normalize to [0.6, 0.8, 0]
              })),
              usage: { prompt_tokens: 12 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("normalizes L2 vectors and executes OpenAI embedding requests through SSRF-safe fetch", async () => {
    const vec = normalizeL2([3, 4, 0]);
    expect(vec[0]).toBeCloseTo(0.6, 5);
    expect(vec[1]).toBeCloseTo(0.8, 5);
    expect(formatPgVectorLiteral([0.5, -0.25])).toBe("[0.5,-0.25]");

    const provider = new OpenAIEmbeddingProvider({ testAllowHttpLocalhost: true });
    const result = await provider.embed({
      texts: ["hybrid retrieval test"],
      model: "text-embedding-3-small",
      credentials: {
        provider: "openai",
        apiKey: "sk-test-embed",
        baseUrl: `http://127.0.0.1:${port}/v1`,
      },
    });
    expect(result.dimensions).toBe(3);
    expect(result.vectors[0]?.[0]).toBeCloseTo(0.6, 5);
    expect(result.inputTokens).toBe(12);
  });

  it("fuses keyword & semantic ranks with Reciprocal Rank Fusion and suppresses duplicate chunks", () => {
    const mk = (chunkId: string, documentId: string, rawScore: number): RetrievalCandidateItem => ({
      chunkId,
      documentId,
      filename: `${documentId}.md`,
      projectId: "proj-1",
      chunkIndex: 0,
      pageNumber: 1,
      sectionTitle: "Security",
      content: `Content for ${chunkId}`,
      rawScore,
    });

    const ranked = computeReciprocalRankFusion({
      keywordResults: [mk("c1", "doc1", 0.9), mk("c2", "doc2", 0.4)],
      semanticResults: [mk("c2", "doc2", 0.88), mk("c1", "doc1", 0.82), mk("c3", "doc3", 0.05)], // c3 filtered (<0.15)
      limit: 5,
    });

    expect(ranked.map((r) => r.chunkId)).toHaveLength(2);
    // c1 (rank 1 + rank 2) slightly edges c2 (rank 2 + rank 1 -> tie broken cleanly; both have keyword + semantic ranks)
    expect(ranked[0]?.keywordRank).not.toBeNull();
    expect(ranked[0]?.semanticRank).not.toBeNull();
  });

  it("computes Recall@K, Precision@K, MRR, and latency on an evaluation suite", async () => {
    const report = await evaluateRetrievalSuite({
      k: 2,
      cases: [
        { queryId: "q1", query: "AES-256-GCM", expectedDocumentIds: ["doc-vault"] },
        { queryId: "q2", query: "ZIP bomb limits", expectedDocumentIds: ["doc-upload"] },
      ],
      runSearch: async (query) => {
        if (query.includes("AES")) return [{ documentId: "doc-vault" }, { documentId: "doc-other" }];
        return [{ documentId: "doc-other" }, { documentId: "doc-upload" }];
      },
    });

    expect(report.queryCount).toBe(2);
    expect(report.recallAtK).toBe(1);
    expect(report.precisionAtK).toBe(0.5);
    expect(report.meanReciprocalRank).toBe(0.75);
  });
});
