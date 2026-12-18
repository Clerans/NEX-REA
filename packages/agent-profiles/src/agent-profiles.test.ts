import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ToolDefinition, ToolPolicyDecision } from "@nexvision/tools";
import {
  BUILTIN_AGENT_PROFILES,
  getBuiltinAgentProfile,
  intersectProfileBudget,
  intersectProfileToolPermission,
  isProviderAllowedByProfile,
} from "./index.js";

const makeTool = (overrides: Partial<ToolDefinition> = {}): ToolDefinition => ({
  id: "tool-1",
  name: "builtin.knowledge.search_documents",
  description: "Search docs",
  version: "1.0.0",
  category: "knowledge_management",
  source: "BUILTIN",
  riskLevel: "LOW",
  executionMode: "SYNC",
  permissionPolicy: "AUTO",
  timeoutMs: 5000,
  enabled: true,
  inputSchema: z.object({}),
  outputSchema: z.any(),
  inputJsonSchema: { type: "object", properties: {} },
  ...overrides,
});

describe("@nexvision/agent-profiles", () => {
  it("provides all 6 required built-in specialist profiles", () => {
    expect(BUILTIN_AGENT_PROFILES).toHaveLength(6);
    expect(getBuiltinAgentProfile("research-agent")?.category).toBe("RESEARCH");
    expect(getBuiltinAgentProfile("software-engineering-agent")?.category).toBe("ENGINEERING");
    expect(getBuiltinAgentProfile("data-analysis-agent")?.category).toBe("ANALYSIS");
    expect(getBuiltinAgentProfile("documentation-agent")?.category).toBe("DOCUMENTATION");
    expect(getBuiltinAgentProfile("business-analyst-agent")?.category).toBe("BUSINESS");
    expect(getBuiltinAgentProfile("workflow-agent")?.category).toBe("WORKFLOW");
  });

  it("never allows a profile to override a platform DENY or elevate risk/approval", () => {
    const profile = getBuiltinAgentProfile("software-engineering-agent")!;
    const platformDeny: ToolPolicyDecision = {
      decision: "DENY",
      effectiveRiskLevel: "LOW",
      policyVersion: 1,
      reason: "Denied by org admin",
    };

    const resDenied = intersectProfileToolPermission({
      tool: makeTool(),
      platformDecision: platformDeny,
      profile: profile.spec,
    });
    expect(resDenied.decision).toBe("DENY");
    expect(resDenied.reason).toBe("Denied by org admin");

    const platformRequireApproval: ToolPolicyDecision = {
      decision: "ASK",
      effectiveRiskLevel: "HIGH",
      policyVersion: 1,
      reason: "High risk requires approval",
    };
    const resApproval = intersectProfileToolPermission({
      tool: makeTool({ name: "builtin.knowledge.search_memory", riskLevel: "HIGH" }),
      platformDecision: platformRequireApproval,
      profile: profile.spec,
    });
    expect(resApproval.decision).toBe("ASK");

    // Profile risk ceiling blocks CRITICAL tools even if platform allowed
    const criticalRes = intersectProfileToolPermission({
      tool: makeTool({ name: "builtin.knowledge.search_memory", riskLevel: "CRITICAL" }),
      platformDecision: {
        decision: "ASK",
        effectiveRiskLevel: "CRITICAL",
        policyVersion: 1,
        reason: "Allowed with approval",
      },
      profile: profile.spec,
    });
    expect(criticalRes.decision).toBe("DENY");
  });

  it("clamps budgets strictly below platform caps and filters providers", () => {
    const profile = getBuiltinAgentProfile("data-analysis-agent")!;
    const clamped = intersectProfileBudget(
      {
        maxSteps: 4,
        maxToolCalls: 20,
        maxInputTokens: 50_000,
        maxOutputTokens: 32_000,
        maxCostPicoUsd: 100_000_000_000n,
        maxRuntimeMs: 60_000,
      },
      profile.spec,
    );
    expect(clamped.maxSteps).toBe(4);
    expect(clamped.maxToolCalls).toBe(10);
    expect(clamped.maxInputTokens).toBe(50_000);
    expect(clamped.maxCostPicoUsd).toBe(100_000_000_000n);
    expect(isProviderAllowedByProfile("openai", profile.spec)).toBe(true);
    expect(isProviderAllowedByProfile("unknown", profile.spec)).toBe(false);
  });
});
