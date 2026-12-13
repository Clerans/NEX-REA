import { createHash, timingSafeEqual } from "node:crypto";
import type {
  OrganizationToolRule,
  ToolPermissionPolicy,
  ToolPolicyDecision,
  ToolPolicyEvaluationInput,
  ToolRiskLevel,
} from "./types.js";

const RISK_RANK: Record<ToolRiskLevel, number> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
};

export const escalateRiskLevel = (a: ToolRiskLevel, b: ToolRiskLevel): ToolRiskLevel =>
  RISK_RANK[a] >= RISK_RANK[b] ? a : b;

const matchesOrgRule = (rule: OrganizationToolRule, toolId: string): boolean => {
  if (rule.toolId && rule.toolId === toolId) return true;
  if (rule.toolKeyPattern) {
    if (rule.toolKeyPattern === "*") return true;
    if (rule.toolKeyPattern.endsWith("*")) {
      return toolId.startsWith(rule.toolKeyPattern.slice(0, -1));
    }
    return rule.toolKeyPattern === toolId;
  }
  return false;
};

const defaultPolicyForRisk = (risk: ToolRiskLevel, basePolicy: ToolPermissionPolicy): ToolPermissionPolicy => {
  if (basePolicy === "DENY") return "DENY";
  switch (risk) {
    case "LOW":
      return basePolicy;
    case "MEDIUM":
      return basePolicy === "AUTO" ? "AUTO" : "ASK";
    case "HIGH":
      return "ASK";
    case "CRITICAL":
      // Critical operations require explicit elevated opt-in or stay disabled
      return basePolicy === "ASK" ? "ASK" : "DENY";
  }
};

/**
 * Evaluates platform, organization, workspace, and user permissions for a tool invocation.
 * Implements strict deny-by-default precedence:
 * 1. RBAC `tool:execute` required
 * 2. Platform tool registration must be enabled
 * 3. Organization DENY / disable / raised risk strictly overrides workspace & user allow
 * 4. Workspace allowlist / disabled / explicit DENY overrides user allow
 * 5. External MCP tools never auto-execute unless explicitly authorized at workspace/org level
 */
export const evaluateToolPermission = (input: ToolPolicyEvaluationInput): ToolPolicyDecision => {
  const { tool } = input;
  const policyVersion = input.workspaceRule?.policyVersion ?? input.policyVersion ?? 1;

  if (!input.rbacPermissions.has("tool:execute")) {
    return {
      decision: "DENY",
      effectiveRiskLevel: tool.riskLevel,
      policyVersion,
      reason: "Caller role lacks 'tool:execute' permission.",
    };
  }

  if (!tool.enabled) {
    return {
      decision: "DENY",
      effectiveRiskLevel: tool.riskLevel,
      policyVersion,
      reason: `Tool '${tool.id}' is disabled at platform level.`,
    };
  }

  if (tool.workspaceId && tool.workspaceId !== input.workspaceId) {
    return {
      decision: "DENY",
      effectiveRiskLevel: tool.riskLevel,
      policyVersion,
      reason: `Tool '${tool.id}' does not belong to workspace '${input.workspaceId}'.`,
    };
  }

  // Risk can never be downgraded below platform definition
  let effectiveRisk = tool.riskLevel;
  if (input.workspaceRule?.riskOverride) {
    effectiveRisk = escalateRiskLevel(effectiveRisk, input.workspaceRule.riskOverride);
  }

  // Evaluate organization rules (strict authority)
  let orgDecision: "ALLOW" | "REQUIRE_APPROVAL" | null = null;
  let maxVersion = policyVersion;
  if (input.organizationId && input.orgRules && input.orgRules.length > 0) {
    for (const rule of input.orgRules) {
      if (!matchesOrgRule(rule, tool.id)) continue;
      maxVersion = Math.max(maxVersion, rule.policyVersion);
      if (rule.minRiskLevel) {
        effectiveRisk = escalateRiskLevel(effectiveRisk, rule.minRiskLevel);
      }
      if (!rule.enabled || rule.effect === "DENY") {
        return {
          decision: "DENY",
          effectiveRiskLevel: effectiveRisk,
          policyVersion: maxVersion,
          reason: `Tool '${tool.id}' is prohibited by organization policy.`,
        };
      }
      if (rule.effect === "REQUIRE_APPROVAL") {
        orgDecision = "REQUIRE_APPROVAL";
      } else if (rule.effect === "ALLOW" && orgDecision === null) {
        orgDecision = "ALLOW";
      }
    }
  }

  // Evaluate workspace rule / allowlist
  const wsRule = input.workspaceRule;
  if (wsRule) {
    if (!wsRule.enabled || wsRule.policyOverride === "DENY") {
      return {
        decision: "DENY",
        effectiveRiskLevel: effectiveRisk,
        policyVersion: maxVersion,
        reason: `Tool '${tool.id}' is disabled in workspace policy.`,
      };
    }
  } else if (input.workspaceHasAllowlist && tool.source === "MCP") {
    return {
      decision: "DENY",
      effectiveRiskLevel: effectiveRisk,
      policyVersion: maxVersion,
      reason: `Tool '${tool.id}' is not present in workspace allowlist.`,
    };
  }

  // Evaluate user/project rule
  const matchingUserRules = (input.userRules ?? []).filter(
    (r) => r.toolId === tool.id && (r.projectId === null || r.projectId === input.projectId),
  );
  if (matchingUserRules.some((r) => r.effect === "DENY")) {
    return {
      decision: "DENY",
      effectiveRiskLevel: effectiveRisk,
      policyVersion: maxVersion,
      reason: `Tool '${tool.id}' is denied by user/project policy.`,
    };
  }

  // Compute effective policy
  const basePolicy: ToolPermissionPolicy = wsRule?.policyOverride ?? tool.permissionPolicy;
  let finalDecision = defaultPolicyForRisk(effectiveRisk, basePolicy);

  // External MCP CRITICAL tools remain disabled by default unless explicitly placed on ASK by workspace admin
  if (tool.source === "MCP" && effectiveRisk === "CRITICAL" && wsRule?.policyOverride !== "ASK") {
    return {
      decision: "DENY",
      effectiveRiskLevel: effectiveRisk,
      policyVersion: maxVersion,
      reason: "Critical external MCP tools are disabled unless explicitly configured for elevated approval.",
    };
  }

  if (matchingUserRules.some((r) => r.effect === "ASK") && finalDecision === "AUTO") {
    finalDecision = "ASK";
  }

  if (orgDecision === "REQUIRE_APPROVAL" && finalDecision === "AUTO") {
    finalDecision = "ASK";
  }

  // Enforce non-downgrade for HIGH & CRITICAL even if workspace tried to set AUTO
  if ((effectiveRisk === "HIGH" || effectiveRisk === "CRITICAL") && finalDecision === "AUTO") {
    finalDecision = "ASK";
  }

  if (finalDecision === "DENY") {
    return {
      decision: "DENY",
      effectiveRiskLevel: effectiveRisk,
      policyVersion: maxVersion,
      reason: `Tool '${tool.id}' is denied by default policy.`,
    };
  }

  return {
    decision: finalDecision,
    effectiveRiskLevel: effectiveRisk,
    policyVersion: maxVersion,
    reason:
      finalDecision === "ASK"
        ? `Explicit human approval required (${effectiveRisk} risk).`
        : "Authorized for policy-backed execution.",
  };
};

const canonicalizeValue = (val: unknown): unknown => {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(val as Record<string, unknown>).sort()) {
    const v = (val as Record<string, unknown>)[key];
    if (v !== undefined) {
      sorted[key] = canonicalizeValue(v);
    }
  }
  return sorted;
};

export interface ApprovalBindingPayload {
  readonly toolId: string;
  readonly mcpServerId: string | null;
  readonly args: unknown;
  readonly workspaceId: string;
  readonly userId: string;
  readonly agentRunId: string | null;
  readonly policyVersion: number;
}

/** Computes a SHA-256 integrity hash binding an approval to the exact validated operation context. */
export const computeApprovalRequestHash = (payload: ApprovalBindingPayload): string => {
  const canonical = JSON.stringify({
    toolId: payload.toolId,
    mcpServerId: payload.mcpServerId,
    args: canonicalizeValue(payload.args),
    workspaceId: payload.workspaceId,
    userId: payload.userId,
    agentRunId: payload.agentRunId,
    policyVersion: payload.policyVersion,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
};

export const verifyApprovalRequestHash = (
  expectedHash: string,
  payload: ApprovalBindingPayload,
): boolean => {
  const computed = computeApprovalRequestHash(payload);
  const a = Buffer.from(expectedHash, "hex");
  const b = Buffer.from(computed, "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};
