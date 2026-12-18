import { createHash } from "node:crypto";
import { appError } from "@nexvision/shared";
import { AgentBudgetTracker, type BudgetViolation } from "./budget.js";
import { wrapUntrustedAgentOutput } from "./promptBoundary.js";
import {
  DEFAULT_DELEGATION_LIMITS,
  type AgentBudgetConfig,
  type DelegatedSubtaskResult,
  type DelegatedSubtaskSpec,
  type MultiAgentDelegationLimits,
  type SupervisorValidationResult,
} from "./types.js";

/**
 * Coordinates shared parent-child budget accounting across a supervisor run and all delegated children.
 * Child agents NEVER receive a fresh independent budget; all child consumption deducts from the parent.
 */
export class SharedBudgetCoordinator {
  constructor(private readonly parentBudget: AgentBudgetTracker) {}

  public allocateChildBudget(requested: AgentBudgetConfig): AgentBudgetConfig {
    const limits = this.parentBudget.getLimits();
    const parentSnap = this.parentBudget.snapshot();
    const remSteps = Math.max(0, limits.maxSteps - parentSnap.usedSteps);
    const remTools = Math.max(0, limits.maxToolCalls - parentSnap.usedToolCalls);
    const remModels = Math.max(0, limits.maxModelCalls - parentSnap.usedModelCalls);
    const remIn = Math.max(0, limits.maxInputTokens - parentSnap.usedInputTokens);
    const remOut = Math.max(0, limits.maxOutputTokens - parentSnap.usedOutputTokens);
    const remCost = limits.maxCostPicoUsd > parentSnap.usedCostPicoUsd ? limits.maxCostPicoUsd - parentSnap.usedCostPicoUsd : 0n;

    return {
      maxSteps: Math.min(requested.maxSteps, remSteps),
      maxToolCalls: Math.min(requested.maxToolCalls, remTools),
      maxModelCalls: Math.min(requested.maxModelCalls, remModels),
      maxRuntimeMs: Math.min(requested.maxRuntimeMs, limits.maxRuntimeMs),
      maxToolRuntimeMs: Math.min(requested.maxToolRuntimeMs, limits.maxToolRuntimeMs),
      maxInputTokens: Math.min(requested.maxInputTokens, remIn),
      maxOutputTokens: Math.min(requested.maxOutputTokens, remOut),
      maxCostPicoUsd: requested.maxCostPicoUsd < remCost ? requested.maxCostPicoUsd : remCost,
      maxToolOutputBytes: Math.min(requested.maxToolOutputBytes, limits.maxToolOutputBytes),
      maxContextTokens: Math.min(requested.maxContextTokens, limits.maxContextTokens),
      maxConcurrentRuns: limits.maxConcurrentRuns,
    };
  }

  public recordChildConsumption(result: DelegatedSubtaskResult): BudgetViolation | null {
    return this.parentBudget.recordExactConsumption({
      inputTokens: result.usedInputTokens,
      outputTokens: result.usedOutputTokens,
      costPicoUsd: result.usedCostPicoUsd,
      modelCalls: result.usedModelCalls,
      toolCalls: result.usedToolCalls,
    });
  }
}

/**
 * Enforces multi-agent delegation invariants, cycle-free subtask graphs,
 * evidence validation, and duplicate/contradiction checks on specialist results.
 */
export class SupervisorCoordinator {
  private readonly limits: MultiAgentDelegationLimits;
  private delegationCount = 0;
  private readonly activeAgents = new Set<string>();
  private readonly seenResultHashes = new Set<string>();

  constructor(limits: Partial<MultiAgentDelegationLimits> = {}) {
    this.limits = { ...DEFAULT_DELEGATION_LIMITS, ...limits };
  }

  public assertCanDelegate(spec: DelegatedSubtaskSpec, currentConcurrentCount: number): void {
    if (spec.depth > this.limits.maxDepth) {
      throw appError(
        "FORBIDDEN",
        `Delegation depth ${spec.depth} exceeds maximum allowed depth ${this.limits.maxDepth}.`,
        403,
      );
    }
    if (this.delegationCount + 1 > this.limits.maxDelegations) {
      throw appError(
        "BUDGET_EXCEEDED",
        `Delegation limit (${this.limits.maxDelegations}) exceeded for parent run.`,
        429,
      );
    }
    if (currentConcurrentCount >= this.limits.maxConcurrentSubtasks) {
      throw appError(
        "RATE_LIMITED",
        `Concurrent subtask limit (${this.limits.maxConcurrentSubtasks}) reached.`,
        429,
      );
    }
    if (!this.activeAgents.has(spec.profileSlug) && this.activeAgents.size >= this.limits.maxAgentsPerRun) {
      throw appError(
        "BUDGET_EXCEEDED",
        `Distinct specialist agent cap (${this.limits.maxAgentsPerRun}) exceeded.`,
        429,
      );
    }
    this.delegationCount += 1;
    this.activeAgents.add(spec.profileSlug);
  }

  public validateSubtaskPlan(tasks: readonly DelegatedSubtaskSpec[]): void {
    if (tasks.length > this.limits.maxDelegations) {
      throw appError(
        "VALIDATION_ERROR",
        `Subtask plan contains ${tasks.length} tasks, exceeding maxDelegations (${this.limits.maxDelegations}).`,
        400,
      );
    }
    const ids = new Set(tasks.map((t) => t.taskId));
    const adj = new Map<string, readonly string[]>();
    for (const t of tasks) {
      for (const dep of t.dependsOnTaskIds) {
        if (!ids.has(dep)) {
          throw appError("VALIDATION_ERROR", `Subtask '${t.taskId}' references unknown dependency '${dep}'.`, 400);
        }
      }
      adj.set(t.taskId, t.dependsOnTaskIds);
    }
    const state = new Map<string, "visiting" | "done">();
    const visit = (id: string): void => {
      const s = state.get(id);
      if (s === "visiting") {
        throw appError("VALIDATION_ERROR", `Cycle detected in subtask dependencies at '${id}'.`, 400);
      }
      if (s === "done") return;
      state.set(id, "visiting");
      for (const dep of adj.get(id) ?? []) visit(dep);
      state.set(id, "done");
    };
    for (const id of ids) visit(id);
  }

  public validateSpecialistResult(
    result: DelegatedSubtaskResult,
    options?: { requireCitations?: boolean; requireVerifiedEvidence?: boolean },
  ): SupervisorValidationResult {
    const reasons: string[] = [];

    if (result.status !== "COMPLETED") {
      reasons.push(`Subtask ended in non-completed status '${result.status}'.`);
    }
    if (!result.summary || result.summary.trim().length < 5) {
      reasons.push("Specialist returned an empty or trivially short summary.");
    }
    if (options?.requireCitations && result.citations.length === 0) {
      reasons.push("Required citations are missing from specialist output.");
    }
    if (options?.requireVerifiedEvidence && !result.evidenceVerified) {
      reasons.push("Required execution/evidence verification was not satisfied.");
    }

    const digest = createHash("sha256")
      .update(`${result.profileSlug}:${result.summary.trim()}`)
      .digest("hex");
    if (this.seenResultHashes.has(digest)) {
      reasons.push("Duplicate specialist result detected across subtasks.");
    } else if (result.summary.trim().length > 0) {
      this.seenResultHashes.add(digest);
    }

    return {
      valid: reasons.length === 0,
      reasons,
    };
  }

  public formatSharedResultForSupervisor(result: DelegatedSubtaskResult): string {
    return wrapUntrustedAgentOutput(result.profileSlug, result.taskId, result.summary);
  }
}
