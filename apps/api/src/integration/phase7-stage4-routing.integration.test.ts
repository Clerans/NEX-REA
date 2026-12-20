import "dotenv/config";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import {
  classifyTask,
  DEFAULT_NORMALIZED_CAPABILITIES,
  estimateContextTokens,
  resolveEffectiveRoutingPolicy,
  selectOptimalModel,
  type RoutingMode,
} from "@nexvision/routing";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";

describe("Phase 7 Stage 4 Model Intelligence, Routing Policy, Security & Benchmark Suite", () => {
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
    db = createPrismaDatabase(config.databaseUrl);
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

  const registerUser = async (suffix: string) => {
    const agent = request.agent(app);
    const email = `stage4-${runTag}-${suffix}@nexvision.test`;
    const res = await agent.post("/api/v1/auth/register").send({
      email,
      password: "StrongPassword!12345",
      displayName: `Stage4 ${suffix}`,
    });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return { agent, userId: res.body.user.id as string, email };
  };

  it("enforces model capability catalog, org policy precedence, decision persistence, analytics, cross-tenant isolation, and repeatable policy benchmark", async () => {
    const owner = await registerUser("owner");
    const outsider = await registerUser("outsider");

    // 1. Models, capabilities, and provider health endpoints
    const [modelsRes, capsRes, gptRes, healthRes] = await Promise.all([
      owner.agent.get("/api/v1/models"),
      owner.agent.get("/api/v1/models/capabilities"),
      owner.agent.get("/api/v1/models/gpt-4.1"),
      owner.agent.get("/api/v1/providers/health"),
    ]);
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.body.models.length).toBeGreaterThanOrEqual(6);
    expect(capsRes.status).toBe(200);
    expect(gptRes.status).toBe(200);
    expect(gptRes.body.model.modelId).toBe("gpt-4.1");
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.providers).toHaveLength(5);

    // 2. Create Org & Workspace
    const orgRes = await owner.agent.post("/api/v1/organizations").send({
      name: `Stage4 Org ${runTag}`,
      slug: `stage4-org-${runTag}`,
    });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    createdOrgIds.push(orgId);

    const wsRes = await owner.agent.post("/api/v1/workspaces").send({
      type: "ORGANIZATION",
      organizationId: orgId,
      name: `Stage4 WS ${runTag}`,
    });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;

    // Seed workspace provider credentials for openai, anthropic, and gemini via encrypted vault API
    for (const slug of ["openai", "anthropic", "gemini"] as const) {
      const credRes = await owner.agent
        .post(`/api/v1/workspaces/${workspaceId}/providers`)
        .send({
          providerSlug: slug,
          label: `Stage4 ${slug}`,
          apiKey: `sk-stage4-test-${slug}-key-123456`,
        });
      expect(credRes.status).toBe(201);
    }

    // 3. Configure Org Routing Policy blocking gemini + user tries to pin gemini -> Org policy MUST win
    const patchOrgRes = await owner.agent
      .patch(`/api/v1/organizations/${orgId}/routing/policy`)
      .send({
        defaultMode: "COST_OPTIMIZED",
        blockedProviders: ["gemini"],
        allowUserOverride: true,
        allowFallback: true,
      });
    expect(patchOrgRes.status).toBe(200);

    const patchUserRes = await owner.agent.patch("/api/v1/users/me/routing/preferences").send({
      preferredProvider: "gemini",
      preferredModel: "gemini-2.5-flash",
      defaultMode: "COST_OPTIMIZED",
      pinModel: true,
    });
    expect(patchUserRes.status).toBe(200);

    // Clear pinModel so org policy allows non-pinned eligible models, or verify pinned-to-blocked throws 422
    const pinnedBlockedEval = await owner.agent
      .post(`/api/v1/workspaces/${workspaceId}/routing/evaluate`)
      .send({ promptHint: "Write a TypeScript sorting helper" });
    expect(pinnedBlockedEval.status).toBe(422);

    // Unpin user preference; user still prefers gemini, org blocks gemini -> openai gpt-4.1-mini wins COST_OPTIMIZED
    await owner.agent.patch("/api/v1/users/me/routing/preferences").send({ pinModel: false });
    const evalRes = await owner.agent
      .post(`/api/v1/workspaces/${workspaceId}/routing/evaluate`)
      .send({
        promptHint: "Implement a TypeScript binary search function",
        requiresTools: true,
      });
    expect(evalRes.status).toBe(200);
    expect(evalRes.body.decision.selected.provider).toBe("openai");
    expect(evalRes.body.decision.taskCategory).toBe("TOOL_ORCHESTRATION");
    expect(
      (evalRes.body.decision.rejectedCandidates as Array<{ provider: string }>).some(
        (r) => r.provider === "gemini",
      ),
    ).toBe(true);

    // 4. Analytics endpoint reflects logged decision
    const analyticsRes = await owner.agent.get(`/api/v1/organizations/${orgId}/routing/analytics`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.totalDecisions).toBeGreaterThanOrEqual(1);

    // 5. Cross-tenant security isolation (outsider receives 403)
    const [outPolicyGet, outPolicyPatch, outAnalytics] = await Promise.all([
      outsider.agent.get(`/api/v1/organizations/${orgId}/routing/policy`),
      outsider.agent
        .patch(`/api/v1/organizations/${orgId}/routing/policy`)
        .send({ blockedProviders: [] }),
      outsider.agent.get(`/api/v1/organizations/${orgId}/routing/analytics`),
    ]);
    expect(outPolicyGet.status).toBe(403);
    expect(outPolicyPatch.status).toBe(403);
    expect(outAnalytics.status).toBe(403);

    // 6. Repeatable Benchmark Suite across 4 modes on 5 representative workloads
    const workloads = [
      { name: "general_chat", promptHint: "Summarize what NEXVISION AI does", requiresTools: false },
      { name: "code_gen", promptHint: "Implement a TypeScript LRU cache", requiresTools: true },
      { name: "debugging", promptHint: "Debug failing test stack trace", requiresTools: false },
      { name: "structured", promptHint: "Extract entities", requiresStructuredOutput: true },
      { name: "reasoning", promptHint: "Prove invariant", requiresReasoning: true },
    ];
    const candidates = [
      { provider: "openai" as const, modelId: "gpt-4.1", credentialId: "c1" },
      { provider: "openai" as const, modelId: "gpt-4.1-mini", credentialId: "c1" },
      { provider: "anthropic" as const, modelId: "claude-sonnet-4-5", credentialId: "c2" },
      { provider: "anthropic" as const, modelId: "claude-haiku-4-5", credentialId: "c2" },
      { provider: "gemini" as const, modelId: "gemini-2.5-flash", credentialId: "c3" },
      { provider: "gemini" as const, modelId: "gemini-2.5-pro", credentialId: "c3" },
    ];
    const modes: RoutingMode[] = ["COST_OPTIMIZED", "BALANCED", "QUALITY_FIRST", "LOW_LATENCY"];
    for (const mode of modes) {
      let totalEstPico = 0n;
      const t0 = performance.now();
      const picks: string[] = [];
      for (const w of workloads) {
        const est = estimateContextTokens({ userInput: w.promptHint, expectedOutputTokens: 1024 });
        const task = classifyTask(w);
        const policy = resolveEffectiveRoutingPolicy({ orgPolicy: { defaultMode: mode } });
        const dec = selectOptimalModel({
          availableCandidates: candidates,
          capabilities: DEFAULT_NORMALIZED_CAPABILITIES,
          taskCategory: task.category,
          requirements: task.inferredRequirements,
          contextEstimate: est,
          policy,
        });
        totalEstPico += dec.selected.estimatedCostPicoUsd;
        picks.push(`${w.name}->${dec.selected.candidate.modelId}`);
      }
      const elapsedMs = performance.now() - t0;
      console.info(
        `[STAGE4_BENCH] mode=${mode} totalEstPicoUsd=${totalEstPico.toString()} elapsedMs=${elapsedMs.toFixed(2)} picks=${picks.join(",")}`,
      );
    }
  }, 45_000);
});
