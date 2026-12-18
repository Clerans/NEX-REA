import { appError } from "@nexvision/shared";
import type { AgentRunStatus } from "./types.js";

const VALID_AGENT_TRANSITIONS: Record<AgentRunStatus, ReadonlySet<AgentRunStatus>> = {
  CREATED: new Set(["PLANNING", "DELEGATING", "RUNNING", "PAUSED", "CANCELLED", "FAILED"]),
  PLANNING: new Set(["DELEGATING", "RUNNING", "WAITING_FOR_APPROVAL", "PAUSED", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  DELEGATING: new Set(["WAITING_FOR_AGENT", "RUNNING", "REVIEWING", "PAUSED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  WAITING_FOR_AGENT: new Set(["REVIEWING", "REPLANNING", "WAITING_FOR_APPROVAL", "PAUSED", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  RUNNING: new Set(["PLANNING", "DELEGATING", "WAITING_FOR_APPROVAL", "WAITING_FOR_TOOL", "REVIEWING", "PAUSED", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  WAITING_FOR_APPROVAL: new Set(["RUNNING", "WAITING_FOR_TOOL", "WAITING_FOR_AGENT", "PAUSED", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"]),
  WAITING_FOR_TOOL: new Set(["RUNNING", "WAITING_FOR_APPROVAL", "REVIEWING", "PAUSED", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  REVIEWING: new Set(["REPLANNING", "DELEGATING", "COMPLETED", "FAILED", "CANCELLED", "BUDGET_EXCEEDED"]),
  REPLANNING: new Set(["DELEGATING", "RUNNING", "COMPLETED", "FAILED", "CANCELLED", "BUDGET_EXCEEDED"]),
  PAUSED: new Set(["PLANNING", "DELEGATING", "RUNNING", "WAITING_FOR_APPROVAL", "WAITING_FOR_AGENT", "CANCELLED", "FAILED", "TIMED_OUT"]),
  COMPLETED: new Set(),
  FAILED: new Set(),
  CANCELLED: new Set(),
  TIMED_OUT: new Set(),
  BUDGET_EXCEEDED: new Set(),
};

export const canTransitionAgentStatus = (from: AgentRunStatus, to: AgentRunStatus): boolean =>
  VALID_AGENT_TRANSITIONS[from].has(to);

export const assertAgentTransition = (from: AgentRunStatus, to: AgentRunStatus): void => {
  if (!canTransitionAgentStatus(from, to)) {
    throw appError("CONFLICT", `Illegal agent state transition from '${from}' to '${to}'.`, 409);
  }
};

export const isTerminalAgentStatus = (status: AgentRunStatus): boolean =>
  status === "COMPLETED" ||
  status === "FAILED" ||
  status === "CANCELLED" ||
  status === "TIMED_OUT" ||
  status === "BUDGET_EXCEEDED";
