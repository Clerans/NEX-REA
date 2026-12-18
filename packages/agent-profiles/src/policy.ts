import type { ToolDefinition, ToolPolicyDecision, ToolRiskLevel } from "@nexvision/tools";
import type { AgentProfileVersionSpec } from "./types.js";

const PROFILE_RISK_RANK: Record<ToolRiskLevel, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export interface ProfileBudgetEnvelope {
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxCostPicoUsd: bigint;
  readonly maxRuntimeMs: number;
}

/**
 * Computes the strict intersection of platform/org/workspace/user tool authorization
 * with an agent profile's allowlist and risk ceiling.
 *
 * Security invariant: A profile may NEVER grant access to a tool denied by the platform,
 * downgrade risk classification, or waive an approval requirement.
 */
export const intersectProfileToolPermission = (params: {
  readonly tool: ToolDefinition;
  readonly platformDecision: ToolPolicyDecision;
  readonly profile: AgentProfileVersionSpec;
}): ToolPolicyDecision => {
  const { tool, platformDecision, profile } = params;

  if (platformDecision.decision === "DENY") {
    return platformDecision;
  }

  // Risk ceiling check: profile cannot invoke tools above its configured riskCeiling.
  if (PROFILE_RISK_RANK[platformDecision.effectiveRiskLevel] > PROFILE_RISK_RANK[profile.riskCeiling]) {
    return {
      decision: "DENY",
      effectiveRiskLevel: platformDecision.effectiveRiskLevel,
      policyVersion: platformDecision.policyVersion,
      reason: `Tool risk '${platformDecision.effectiveRiskLevel}' exceeds profile risk ceiling '${profile.riskCeiling}'.`,
    };
  }

  // Tool allowlist check (if profile defines explicit allowedTools, tool must match).
  if (
    profile.allowedTools.length > 0 &&
    !profile.allowedTools.includes(tool.name) &&
    !profile.allowedTools.includes(tool.id)
  ) {
    return {
      decision: "DENY",
      effectiveRiskLevel: platformDecision.effectiveRiskLevel,
      policyVersion: platformDecision.policyVersion,
      reason: `Tool '${tool.name}' is not in the agent profile allowlist.`,
    };
  }

  // MCP server allowlist check for MCP tools.
  if (tool.source === "MCP" && tool.mcpServerId) {
    if (!profile.allowedMcpServers.includes(tool.mcpServerId)) {
      return {
        decision: "DENY",
        effectiveRiskLevel: platformDecision.effectiveRiskLevel,
        policyVersion: platformDecision.policyVersion,
        reason: `MCP server '${tool.mcpServerId}' is not permitted for this agent profile.`,
      };
    }
  }

  return platformDecision;
};

/**
 * Clamps a requested budget or profile budget strictly within the parent/platform cap.
 * Profiles can lower limits, never raise them above platform ceilings.
 */
export const intersectProfileBudget = (
  platformCap: ProfileBudgetEnvelope,
  profile: AgentProfileVersionSpec,
): ProfileBudgetEnvelope => ({
  maxSteps: Math.min(platformCap.maxSteps, profile.maxSteps),
  maxToolCalls: Math.min(platformCap.maxToolCalls, profile.maxToolCalls),
  maxInputTokens: Math.min(platformCap.maxInputTokens, profile.maxInputTokens),
  maxOutputTokens: Math.min(platformCap.maxOutputTokens, profile.maxOutputTokens),
  maxCostPicoUsd:
    profile.maxCostPicoUsd < platformCap.maxCostPicoUsd ? profile.maxCostPicoUsd : platformCap.maxCostPicoUsd,
  maxRuntimeMs: Math.min(platformCap.maxRuntimeMs, profile.maxRuntimeMs),
});

export const isProviderAllowedByProfile = (
  providerSlug: string,
  profile: AgentProfileVersionSpec,
): boolean => profile.allowedProviders.length === 0 || profile.allowedProviders.includes(providerSlug);

export const highestRiskLevel = (a: ToolRiskLevel, b: ToolRiskLevel): ToolRiskLevel =>
  PROFILE_RISK_RANK[a] >= PROFILE_RISK_RANK[b] ? a : b;
