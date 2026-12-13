import { appError } from "@nexvision/shared";
import type { AgentRunStatus } from "./types.js";

const VALID_AGENT_TRANSITIONS: Record<AgentRunStatus, ReadonlySet<AgentRunStatus>> = {
  CREATED: new Set(["PLANNING", "RUNNING", "CANCELLED", "FAILED"]),
  PLANNING: new Set(["RUNNING", "WAITING_FOR_APPROVAL", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  RUNNING: new Set(["PLANNING", "WAITING_FOR_APPROVAL", "WAITING_FOR_TOOL", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
  WAITING_FOR_APPROVAL: new Set(["RUNNING", "WAITING_FOR_TOOL", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"]),
  WAITING_FOR_TOOL: new Set(["RUNNING", "WAITING_FOR_APPROVAL", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"]),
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
