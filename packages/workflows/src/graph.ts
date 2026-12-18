import { appError } from "@nexvision/shared";
import type { WorkflowEdgeDefinition, WorkflowNodeDefinition } from "./types.js";

export const MAX_WORKFLOW_NODES = 50;
export const MAX_LOOP_ITERATIONS = 20;

export interface GraphValidationResult {
  readonly valid: boolean;
  readonly topologicalOrder: readonly string[];
  readonly errors: readonly string[];
}

export const validateWorkflowGraph = (
  nodes: readonly WorkflowNodeDefinition[],
  edges: readonly WorkflowEdgeDefinition[],
): GraphValidationResult => {
  const errors: string[] = [];

  if (nodes.length === 0) {
    errors.push("Workflow must contain at least one node.");
    return { valid: false, topologicalOrder: [], errors };
  }
  if (nodes.length > MAX_WORKFLOW_NODES) {
    errors.push(`Workflow exceeds maximum node limit (${MAX_WORKFLOW_NODES}).`);
  }

  const nodeMap = new Map<string, WorkflowNodeDefinition>();
  for (const n of nodes) {
    if (!n.key.trim()) {
      errors.push("All workflow nodes must have a non-empty key.");
      continue;
    }
    if (nodeMap.has(n.key)) {
      errors.push(`Duplicate node key '${n.key}'.`);
    }
    nodeMap.set(n.key, n);

    if (n.type === "LOGIC_LOOP") {
      const maxIter = Number(n.config.maxIterations ?? 0);
      if (!Number.isInteger(maxIter) || maxIter < 1 || maxIter > MAX_LOOP_ITERATIONS) {
        errors.push(
          `Loop node '${n.key}' must specify integer maxIterations between 1 and ${MAX_LOOP_ITERATIONS}.`,
        );
      }
    }
  }

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const key of nodeMap.keys()) {
    inDegree.set(key, 0);
    adj.set(key, []);
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source)) {
      errors.push(`Edge '${e.id}' references missing source node '${e.source}'.`);
      continue;
    }
    if (!nodeMap.has(e.target)) {
      errors.push(`Edge '${e.id}' references missing target node '${e.target}'.`);
      continue;
    }
    if (e.source === e.target) {
      errors.push(`Self-loop edge on node '${e.source}' is forbidden.`);
      continue;
    }
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  // Kahn's topological sort for strict DAG cycle detection
  const queue: string[] = [];
  for (const [key, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(key);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    order.push(curr);
    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (order.length !== nodeMap.size) {
    errors.push("Workflow graph contains a cycle; cyclic edges are prohibited (use bounded LOGIC_LOOP instead).");
  }

  return {
    valid: errors.length === 0,
    topologicalOrder: order,
    errors,
  };
};

export const assertValidWorkflowGraph = (
  nodes: readonly WorkflowNodeDefinition[],
  edges: readonly WorkflowEdgeDefinition[],
): readonly string[] => {
  const res = validateWorkflowGraph(nodes, edges);
  if (!res.valid) {
    throw appError("VALIDATION_ERROR", res.errors.join(" "), 400, { details: { errors: res.errors } });
  }
  return res.topologicalOrder;
};
