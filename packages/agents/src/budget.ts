import { calculateEstimatedCostPicoUsd } from "@nexvision/conversations";
import type { ModelPricingMicros, NormalizedUsage } from "@nexvision/providers";
import type { AgentBudgetConfig, AgentBudgetUsageState } from "./types.js";

export interface BudgetViolation {
  readonly terminalStatus: "BUDGET_EXCEEDED" | "TIMED_OUT";
  readonly code: "BUDGET_EXCEEDED" | "AGENT_TIMEOUT";
  readonly message: string;
}

export class AgentBudgetTracker {
  private state: AgentBudgetUsageState;

  constructor(
    private readonly config: AgentBudgetConfig,
    initialState?: Partial<AgentBudgetUsageState>,
  ) {
    this.state = {
      usedSteps: initialState?.usedSteps ?? 0,
      usedToolCalls: initialState?.usedToolCalls ?? 0,
      usedModelCalls: initialState?.usedModelCalls ?? 0,
      usedInputTokens: initialState?.usedInputTokens ?? 0,
      usedOutputTokens: initialState?.usedOutputTokens ?? 0,
      usedCostPicoUsd: initialState?.usedCostPicoUsd ?? 0n,
      startedAtMs: initialState?.startedAtMs ?? Date.now(),
    };
  }

  public getLimits(): AgentBudgetConfig {
    return this.config;
  }

  public snapshot(): AgentBudgetUsageState {
    return { ...this.state };
  }

  public checkRuntime(): BudgetViolation | null {
    const elapsed = Date.now() - this.state.startedAtMs;
    if (elapsed > this.config.maxRuntimeMs) {
      return {
        terminalStatus: "TIMED_OUT",
        code: "AGENT_TIMEOUT",
        message: `Agent run exceeded maxRuntimeMs (${this.config.maxRuntimeMs}ms).`,
      };
    }
    return null;
  }

  public checkBeforeStep(): BudgetViolation | null {
    const runtimeErr = this.checkRuntime();
    if (runtimeErr) return runtimeErr;

    if (this.state.usedSteps >= this.config.maxSteps) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: `Maximum agent execution steps reached (${this.config.maxSteps}).`,
      };
    }
    return null;
  }

  public checkBeforeModelCall(): BudgetViolation | null {
    const runtimeErr = this.checkRuntime();
    if (runtimeErr) return runtimeErr;

    if (this.state.usedModelCalls >= this.config.maxModelCalls) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: `Maximum model call count reached (${this.config.maxModelCalls}).`,
      };
    }
    if (this.state.usedInputTokens >= this.config.maxInputTokens) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: `Maximum input token budget reached (${this.config.maxInputTokens}).`,
      };
    }
    if (this.state.usedOutputTokens >= this.config.maxOutputTokens) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: `Maximum output token budget reached (${this.config.maxOutputTokens}).`,
      };
    }
    if (this.state.usedCostPicoUsd >= this.config.maxCostPicoUsd) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: "Maximum estimated monetary budget reached for this agent run.",
      };
    }
    return null;
  }

  public checkBeforeToolCall(): BudgetViolation | null {
    const runtimeErr = this.checkRuntime();
    if (runtimeErr) return runtimeErr;

    if (this.state.usedToolCalls >= this.config.maxToolCalls) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: `Maximum tool invocation limit reached (${this.config.maxToolCalls}).`,
      };
    }
    return null;
  }

  public incrementStep(): void {
    this.state = { ...this.state, usedSteps: this.state.usedSteps + 1 };
  }

  public incrementToolCall(): void {
    this.state = { ...this.state, usedToolCalls: this.state.usedToolCalls + 1 };
  }

  public recordModelCall(usage: NormalizedUsage, pricing?: ModelPricingMicros): BudgetViolation | null {
    const stepCost = calculateEstimatedCostPicoUsd(usage, pricing);
    this.state = {
      ...this.state,
      usedModelCalls: this.state.usedModelCalls + 1,
      usedInputTokens: this.state.usedInputTokens + Math.max(0, usage.inputTokens),
      usedOutputTokens:
        this.state.usedOutputTokens + Math.max(0, usage.outputTokens + usage.reasoningTokens),
      usedCostPicoUsd: this.state.usedCostPicoUsd + stepCost,
    };

    if (
      this.state.usedInputTokens > this.config.maxInputTokens ||
      this.state.usedOutputTokens > this.config.maxOutputTokens ||
      this.state.usedCostPicoUsd > this.config.maxCostPicoUsd
    ) {
      return {
        terminalStatus: "BUDGET_EXCEEDED",
        code: "BUDGET_EXCEEDED",
        message: "Agent token or monetary budget exceeded after model step.",
      };
    }
    return null;
  }

  public recordExactConsumption(params: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costPicoUsd: bigint;
    readonly modelCalls: number;
    readonly toolCalls: number;
  }): BudgetViolation | null {
    this.state = {
      ...this.state,
      usedModelCalls: this.state.usedModelCalls + Math.max(0, params.modelCalls),
      usedToolCalls: this.state.usedToolCalls + Math.max(0, params.toolCalls),
      usedInputTokens: this.state.usedInputTokens + Math.max(0, params.inputTokens),
      usedOutputTokens: this.state.usedOutputTokens + Math.max(0, params.outputTokens),
      usedCostPicoUsd: this.state.usedCostPicoUsd + (params.costPicoUsd > 0n ? params.costPicoUsd : 0n),
    };
    return this.checkBeforeModelCall();
  }
}
