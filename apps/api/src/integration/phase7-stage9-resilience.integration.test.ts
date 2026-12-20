import "dotenv/config";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import { SafeTtlCache } from "../resilience/safeCache.js";
import { ProviderConcurrencyLimiter } from "../resilience/concurrencyLimiter.js";

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(2));
};

describe("Phase 7 Stage 9 Performance, Scalability, Concurrency & Resilience Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl, {
      max: config.dbPoolMax,
      idleTimeoutMillis: config.dbPoolIdleMs,
      connectionTimeoutMillis: config.dbConnectTimeoutMs,
      statementTimeoutMs: config.dbStatementTimeoutMs,
      logger,
    });
    await ensureBaselineSeedData(db.prisma);
    redis = createRedisClient(config.redisUrl, logger);

    const runtime = createAppWithRuntime({
      config,
      prisma: db.prisma,
      redis,
      logger,
    });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.prisma.organization
        .deleteMany({ where: { id: { in: createdOrgIds } } })
        .catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user
        .deleteMany({ where: { id: { in: createdUserIds } } })
        .catch(() => undefined);
    }
    await closeRuntime?.();
    await redis?.quit();
    await db?.close();
  });

  it("verifies SafeTtlCache single-flight coalescing, LRU eviction, and ProviderConcurrencyLimiter backpressure", async () => {
    const cache = new SafeTtlCache<string>({ maxEntries: 2, defaultTtlMs: 5000 });
    let loaderCalls = 0;
    const loader = async () => {
      loaderCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return "plans-v1";
    };

    const results = await Promise.all(
      Array.from({ length: 20 }, () => cache.getOrSet("plans", loader)),
    );
    expect(results.every((r) => r === "plans-v1")).toBe(true);
    expect(loaderCalls).toBe(1);
    expect(cache.getStats().coalesced).toBe(19);

    cache.set("k1", "v1");
    cache.set("k2", "v2");
    cache.set("k3", "v3"); // evicts k1
    expect(cache.get("k1")).toBeUndefined();
    expect(cache.get("k3")).toBe("v3");

    const limiter = new ProviderConcurrencyLimiter(2);
    const rel1 = limiter.acquire("openai");
    const rel2 = limiter.acquire("openai");
    expect(() => limiter.acquire("openai")).toThrow(/max concurrent dispatch limit/i);
    // Independent provider unaffected
    const relAnth = limiter.acquire("anthropic");
    rel1();
    rel2();
    relAnth();
    expect(limiter.getSnapshot().length).toBe(0);
  });

  it("verifies Stage 9 PostgreSQL indexes, pool stats, concurrent idempotency, and API load latency p50/p95/p99", async () => {
    // 1. Verify Stage 9 indexes exist in pg_indexes
    const rows = await db.prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'audit_logs_created_at_idx',
          'conversations_workspace_id_is_archived_updated_at_idx',
          'usage_events_organization_id_occurred_at_idx',
          'login_security_events_created_at_idx'
        )
    `;
    expect(rows.length).toBe(4);
    expect(db.getPoolStats().totalCount).toBeGreaterThanOrEqual(1);

    // 2. Register user and verify concurrent idempotent organization creation
    const agent = request.agent(app);
    const reg = await agent.post("/api/v1/auth/register").send({
      email: `stage9-load-${runTag}@nexvision.test`,
      password: "StrongPassword!12345",
      displayName: "Stage9 Load User",
    });
    expect(reg.status).toBe(201);
    createdUserIds.push(reg.body.user.id as string);

    const orgKey = `stage9-org-${runTag}`;
    const orgResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        agent.post("/api/v1/onboarding/organization").send({
          name: `Stage9 Org ${runTag}`,
          idempotencyKey: orgKey,
        }),
      ),
    );
    const orgIds = new Set(
      orgResponses
        .filter((r) => r.status === 200 || r.status === 201)
        .map((r) => r.body.organization.id as string),
    );
    expect(orgIds.size).toBe(1);
    createdOrgIds.push(...orgIds);

    // 3. Concurrent load & latency benchmark across key endpoints (60 requests)
    const endpoints = [
      "/api/v1/health/ready",
      "/api/v1/onboarding/plans",
      "/api/v1/providers/registry",
      "/api/v1/workspaces",
      "/api/v1/onboarding/status",
    ];

    const latenciesMs: number[] = [];
    let failures = 0;

    const batchSize = 15;
    for (let round = 0; round < 4; round++) {
      await Promise.all(
        Array.from({ length: batchSize }, async (_, idx) => {
          const ep = endpoints[(round * batchSize + idx) % endpoints.length]!;
          const t0 = performance.now();
          const res = await agent.get(ep);
          const dt = performance.now() - t0;
          latenciesMs.push(dt);
          if (res.status !== 200) failures += 1;
        }),
      );
    }

    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const p99 = percentile(sorted, 99);
    console.info(
      `[STAGE9_LOAD] requests=${sorted.length} failures=${failures} p50=${p50}ms p95=${p95}ms p99=${p99}ms`,
    );

    expect(failures).toBe(0);
    expect(p95).toBeLessThan(1000);
  }, 45_000);
});
