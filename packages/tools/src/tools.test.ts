import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createLogger } from "@nexvision/observability";
import {
  assertToolTransition,
  compileBoundedJsonSchema,
  computeApprovalRequestHash,
  createBuiltinTools,
  evaluateToolPermission,
  sanitizeAndBoundToolOutput,
  ToolExecutionEngine,
  ToolRegistry,
  validateAndNormalizeJsonSchema,
  verifyApprovalRequestHash,
  type BuiltinToolPorts,
  type ToolDefinition,
} from "./index.js";

const logger = createLogger({ level: "silent", environment: "test" });

const makeDummyPorts = (): BuiltinToolPorts => ({
  searchProjectDocuments: async ({ projectId, query }) => ({
    citations: [
      {
        documentId: "11111111-1111-4111-8111-111111111111",
        filename: "spec.md",
        chunkIndex: 0,
        pageNumber: 1,
        sectionTitle: "Overview",
        content: `Matched ${query} in ${projectId}`,
        score: 0.9,
      },
    ],
  }),
  getDocumentSections: async ({ documentId }) => ({
    documentId,
    filename: "spec.md",
    sections: [{ chunkIndex: 0, pageNumber: 1, sectionTitle: null, content: "Section body" }],
  }),
  searchProjectMemory: async ({ query }) => ({
    memories: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        title: "Region",
        memoryType: "USER_FACT",
        content: `Fact about ${query}`,
        sourceRef: null,
      },
    ],
  }),
  getProjectInstructions: async ({ projectId }) => ({
    projectId,
    name: "Core Project",
    instructions: "Cite everything.",
  }),
  getConversationContext: async ({ conversationId }) => ({
    conversationId,
    title: "Thread",
    messages: [{ role: "user", content: "Hello", createdAt: new Date().toISOString() }],
  }),
  summarizeConversation: async ({ conversationId }) => ({
    conversationId,
    title: "Thread",
    messageCount: 1,
    digest: "User greeted assistant.",
  }),
  readWorkspaceInfo: async ({ workspaceId }) => ({
    id: workspaceId,
    name: "Primary",
    type: "PERSONAL",
    organizationId: null,
  }),
  getProjectMetadata: async ({ projectId }) => ({
    id: projectId,
    name: "Core Project",
    description: null,
    documentCount: 2,
    memoryCount: 1,
  }),
});

describe("@nexvision/tools Registry, Permissions & Execution Engine", () => {
  it("registers all 8 built-in tools and executes with trusted tenant context", async () => {
    const registry = new ToolRegistry();
    registry.registerMany(createBuiltinTools(makeDummyPorts()));
    expect(registry.listAll()).toHaveLength(8);

    const engine = new ToolExecutionEngine();
    const docTool = registry.get("builtin:search_project_documents")!;
    const out = await engine.execute({
      tool: docTool.definition,
      rawArgs: {
        projectId: "33333333-3333-4333-8333-333333333333",
        query: "pgvector",
      },
      context: {
        userId: "u-1",
        workspaceId: "ws-1",
        organizationId: null,
        projectId: "33333333-3333-4333-8333-333333333333",
        permissions: new Set(["tool:execute"]),
        correlationId: "corr-1",
      },
      policyInput: {},
      runner: docTool.handler,
      logger,
    });

    expect(out.status).toBe("SUCCEEDED");
    if (out.status === "SUCCEEDED") {
      expect(out.serializedOutput).toContain("Matched pgvector");
    }
  });

  it("enforces org admin DENY overrides, RBAC checks, and prevents risk downgrades", () => {
    const highTool: ToolDefinition = {
      id: "mcp:srv1:write_issue",
      name: "write_issue",
      description: "Writes an external ticket",
      version: "1.0.0",
      category: "external_integrations",
      source: "MCP",
      mcpServerId: "srv1",
      workspaceId: "ws-1",
      riskLevel: "HIGH",
      executionMode: "MCP",
      permissionPolicy: "ASK",
      timeoutMs: 10_000,
      enabled: true,
      inputSchema: z.object({ title: z.string() }).strict(),
      outputSchema: z.any(),
      inputJsonSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
    };

    // Org DENY strictly beats permissive workspace rule
    const denied = evaluateToolPermission({
      tool: highTool,
      userId: "u-1",
      workspaceId: "ws-1",
      organizationId: "org-1",
      projectId: null,
      rbacPermissions: new Set(["tool:execute"]),
      orgRules: [{ toolId: highTool.id, enabled: false, effect: "DENY", policyVersion: 2 }],
      workspaceRule: { toolId: highTool.id, enabled: true, policyOverride: "AUTO", policyVersion: 1 },
    });
    expect(denied.decision).toBe("DENY");

    // Workspace cannot downgrade HIGH risk to AUTO
    const askOnly = evaluateToolPermission({
      tool: highTool,
      userId: "u-1",
      workspaceId: "ws-1",
      organizationId: null,
      projectId: null,
      rbacPermissions: new Set(["tool:execute"]),
      workspaceRule: { toolId: highTool.id, enabled: true, policyOverride: "AUTO", policyVersion: 3 },
    });
    expect(askOnly.decision).toBe("ASK");
    expect(askOnly.effectiveRiskLevel).toBe("HIGH");

    // Missing RBAC `tool:execute` -> DENY
    const noRbac = evaluateToolPermission({
      tool: { ...highTool, riskLevel: "LOW", permissionPolicy: "AUTO" },
      userId: "u-1",
      workspaceId: "ws-1",
      organizationId: null,
      projectId: null,
      rbacPermissions: new Set(["conversation:read"]),
    });
    expect(noRbac.decision).toBe("DENY");
  });

  it("validates untrusted JSON schemas, rejects prototype pollution, and compiles bounded validators", () => {
    expect(() =>
      validateAndNormalizeJsonSchema({
        type: "object",
        properties: JSON.parse('{"__proto__":{"type":"string"}}'),
      }),
    ).toThrow();

    const safe = validateAndNormalizeJsonSchema({
      type: "object",
      properties: { query: { type: "string", maxLength: 50 }, count: { type: "integer", minimum: 1 } },
      required: ["query"],
    });
    const validator = compileBoundedJsonSchema(safe);
    expect(validator.safeParse({ query: "hello", count: 3 }).success).toBe(true);
    expect(validator.safeParse({ query: "hello", extra: "bad" }).success).toBe(false);
  });

  it("binds approvals cryptographically and detects argument/policy/tenant tampering", () => {
    const hash = computeApprovalRequestHash({
      toolId: "mcp:1:deploy",
      mcpServerId: "1",
      args: { b: 2, a: 1 },
      workspaceId: "ws-1",
      userId: "u-1",
      agentRunId: "run-1",
      policyVersion: 1,
    });

    // Different key order still matches due to canonical sorting
    expect(
      verifyApprovalRequestHash(hash, {
        toolId: "mcp:1:deploy",
        mcpServerId: "1",
        args: { a: 1, b: 2 },
        workspaceId: "ws-1",
        userId: "u-1",
        agentRunId: "run-1",
        policyVersion: 1,
      }),
    ).toBe(true);

    // Tampered argument -> FAIL
    expect(
      verifyApprovalRequestHash(hash, {
        toolId: "mcp:1:deploy",
        mcpServerId: "1",
        args: { a: 1, b: 999 },
        workspaceId: "ws-1",
        userId: "u-1",
        agentRunId: "run-1",
        policyVersion: 1,
      }),
    ).toBe(false);

    // Replayed in different workspace -> FAIL
    expect(
      verifyApprovalRequestHash(hash, {
        toolId: "mcp:1:deploy",
        mcpServerId: "1",
        args: { a: 1, b: 2 },
        workspaceId: "ws-OTHER",
        userId: "u-1",
        agentRunId: "run-1",
        policyVersion: 1,
      }),
    ).toBe(false);
  });

  it("enforces approval checks, execution timeouts, output secret redaction, and FSM terminal immutability", async () => {
    expect(() => assertToolTransition("SUCCEEDED", "RUNNING")).toThrow();
    expect(() => assertToolTransition("DENIED", "AUTHORIZED")).toThrow();

    const engine = new ToolExecutionEngine();
    const highTool: ToolDefinition = {
      id: "custom:slow",
      name: "slow_op",
      description: "Slow sensitive op",
      version: "1.0.0",
      category: "development",
      source: "BUILTIN",
      riskLevel: "HIGH",
      executionMode: "SYNC",
      permissionPolicy: "ASK",
      timeoutMs: 500,
      enabled: true,
      inputSchema: z.object({ cmd: z.string() }).strict(),
      outputSchema: z.any(),
      inputJsonSchema: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] },
    };

    const baseCtx = {
      userId: "u-1",
      workspaceId: "ws-1",
      organizationId: null,
      projectId: null,
      agentRunId: "run-1",
      permissions: new Set(["tool:execute"]),
      correlationId: "c-1",
    };

    // Without approval -> AWAITING_APPROVAL
    const pending = await engine.execute({
      tool: highTool,
      rawArgs: { cmd: "sync" },
      context: baseCtx,
      policyInput: {},
      runner: async () => ({ ok: true }),
      logger,
    });
    expect(pending.status).toBe("AWAITING_APPROVAL");

    // Secret redaction + byte capping
    const sanitized = sanitizeAndBoundToolOutput(
      { token: "sk-1234567890abcdef1234567890", data: "x".repeat(2048) },
      512,
    );
    expect(sanitized.serializedText).not.toContain("sk-1234567890abcdef");
    expect(sanitized.serializedText).toContain("[REDACTED]");
    expect(sanitized.truncated).toBe(true);

    // Timeout enforcement with valid approval
    if (pending.status === "AWAITING_APPROVAL") {
      const timedOut = await engine.execute({
        tool: highTool,
        rawArgs: { cmd: "sync" },
        context: baseCtx,
        policyInput: {},
        approval: {
          id: "app-1",
          status: "APPROVED",
          requestHash: pending.requestHash,
          policyVersion: pending.policyVersion,
          expiresAt: new Date(Date.now() + 60_000),
        },
        runner: async () => new Promise((r) => setTimeout(() => r({ ok: true }), 2_000)),
        logger,
      });
      expect(timedOut.status).toBe("TIMED_OUT");
    }
  });
});
