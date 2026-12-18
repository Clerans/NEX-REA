import { describe, expect, it } from "vitest";
import { AgentBudgetTracker } from "./budget.js";
import { canTransitionAgentStatus } from "./fsm.js";
import { SharedBudgetCoordinator, SupervisorCoordinator } from "./supervisor.js";
import { DEFAULT_AGENT_BUDGET_CONFIG, type DelegatedSubtaskResult } from "./types.js";

describe("Multi-Agent Supervisor & Shared Budget", () => {
  it("supports extended multi-agent FSM states and validates transitions", () => {
    expect(canTransitionAgentStatus("PLANNING", "DELEGATING")).toBe(true);
    expect(canTransitionAgentStatus("DELEGATING", "WAITING_FOR_AGENT")).toBe(true);
    expect(canTransitionAgentStatus("WAITING_FOR_AGENT", "REVIEWING")).toBe(true);
    expect(canTransitionAgentStatus("REVIEWING", "REPLANNING")).toBe(true);
    expect(canTransitionAgentStatus("RUNNING", "PAUSED")).toBe(true);
    expect(canTransitionAgentStatus("COMPLETED", "DELEGATING")).toBe(false);
  });

  it("enforces parent budget ceiling on child allocations and charges consumption", () => {
    const parentBudget = new AgentBudgetTracker({
      ...DEFAULT_AGENT_BUDGET_CONFIG,
      maxSteps: 5,
      maxToolCalls: 4,
      maxCostPicoUsd: 100_000_000_000n,
    });
    parentBudget.incrementToolCall();
    parentBudget.recordExactConsumption({
      inputTokens: 1000,
      outputTokens: 500,
      costPicoUsd: 60_000_000_000n,
      modelCalls: 1,
      toolCalls: 0,
    });

    const coordinator = new SharedBudgetCoordinator(parentBudget);
    const childCap = coordinator.allocateChildBudget({
      ...DEFAULT_AGENT_BUDGET_CONFIG,
      maxToolCalls: 10,
      maxCostPicoUsd: 500_000_000_000n,
    });

    expect(childCap.maxToolCalls).toBe(3); // 4 - 1 remaining
    expect(childCap.maxCostPicoUsd).toBe(40_000_000_000n); // 100B - 60B remaining

    const violation = coordinator.recordChildConsumption({
      taskId: "t-1",
      profileSlug: "research-agent",
      status: "COMPLETED",
      summary: "Research completed",
      citations: ["https://example.com"],
      evidenceVerified: true,
      usedInputTokens: 2000,
      usedOutputTokens: 1000,
      usedToolCalls: 2,
      usedModelCalls: 1,
      usedCostPicoUsd: 50_000_000_000n,
    });
    expect(violation).not.toBeNull();
    expect(violation?.terminalStatus).toBe("BUDGET_EXCEEDED");
  });

  it("enforces delegation depth, cycle detection, duplicate detection, and evidence checks", () => {
    const sup = new SupervisorCoordinator({ maxDepth: 1, maxAgentsPerRun: 2, maxDelegations: 3 });

    expect(() =>
      sup.validateSubtaskPlan([
        { taskId: "a", title: "A", objective: "A", profileSlug: "research-agent", depth: 1, dependsOnTaskIds: ["b"] },
        { taskId: "b", title: "B", objective: "B", profileSlug: "documentation-agent", depth: 1, dependsOnTaskIds: ["a"] },
      ]),
    ).toThrow(/Cycle detected/i);

    expect(() =>
      sup.assertCanDelegate(
        { taskId: "x", title: "X", objective: "X", profileSlug: "research-agent", depth: 2, dependsOnTaskIds: [] },
        0,
      ),
    ).toThrow(/exceeds maximum allowed depth/i);

    const res: DelegatedSubtaskResult = {
      taskId: "t1",
      profileSlug: "research-agent",
      status: "COMPLETED",
      summary: "Verified findings from official docs.",
      citations: [],
      evidenceVerified: false,
      usedInputTokens: 100,
      usedOutputTokens: 50,
      usedToolCalls: 1,
      usedModelCalls: 1,
      usedCostPicoUsd: 1000n,
    };

    const missingCite = sup.validateSpecialistResult(res, { requireCitations: true, requireVerifiedEvidence: true });
    expect(missingCite.valid).toBe(false);
    expect(missingCite.reasons).toHaveLength(2);

    const dup = sup.validateSpecialistResult(res);
    expect(dup.valid).toBe(false);
    expect(dup.reasons[0]).toMatch(/Duplicate/i);
  });
});
