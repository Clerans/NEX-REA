import { assertValidWorkflowGraph } from "./graph.js";
import type {
  WorkflowEdgeDefinition,
  WorkflowExecutionPorts,
  WorkflowExecutionResult,
  WorkflowNodeDefinition,
  WorkflowNodeExecutionRecord,
} from "./types.js";

const evaluateCondition = (config: Record<string, unknown>, inputs: Record<string, unknown>): boolean => {
  const field = typeof config.field === "string" ? config.field : "";
  const op = typeof config.operator === "string" ? config.operator : "truthy";
  const expected = config.value;
  const actual = field ? inputs[field] : Object.values(inputs)[0];

  switch (op) {
    case "eq":
      return actual === expected;
    case "neq":
      return actual !== expected;
    case "contains":
      return typeof actual === "string" && typeof expected === "string" && actual.includes(expected);
    case "gt":
      return Number(actual) > Number(expected);
    case "lt":
      return Number(actual) < Number(expected);
    default:
      return Boolean(actual);
  }
};

export class WorkflowExecutionEngine {
  constructor(private readonly ports: WorkflowExecutionPorts) {}

  public async execute(params: {
    readonly nodes: readonly WorkflowNodeDefinition[];
    readonly edges: readonly WorkflowEdgeDefinition[];
    readonly triggerInput: Record<string, unknown>;
    readonly signal?: AbortSignal;
  }): Promise<WorkflowExecutionResult> {
    const order = assertValidWorkflowGraph(params.nodes, params.edges);
    const nodeMap = new Map(params.nodes.map((n) => [n.key, n]));
    const incomingEdges = new Map<string, WorkflowEdgeDefinition[]>();
    for (const e of params.edges) {
      const list = incomingEdges.get(e.target) ?? [];
      list.push(e);
      incomingEdges.set(e.target, list);
    }

    const outputs = new Map<string, unknown>();
    const branchDecisions = new Map<string, boolean>();
    const records: WorkflowNodeExecutionRecord[] = [];
    let lastOutput: unknown = params.triggerInput;

    for (const key of order) {
      if (params.signal?.aborted) {
        return {
          status: "CANCELLED",
          nodeRecords: records,
          finalOutput: lastOutput,
          errorMessage: "Workflow execution cancelled.",
        };
      }

      const node = nodeMap.get(key)!;
      const incoming = incomingEdges.get(key) ?? [];

      // Check incoming conditional branch gating
      if (incoming.length > 0) {
        const allBlocked = incoming.every((edge) => {
          const parentCond = branchDecisions.get(edge.source);
          if (parentCond === undefined) return false;
          const want = edge.conditionLabel?.toLowerCase();
          if (want === "true" && !parentCond) return true;
          if (want === "false" && parentCond) return true;
          return false;
        });
        if (allBlocked) {
          records.push({ nodeKey: node.key, nodeType: node.type, status: "SKIPPED" });
          continue;
        }
      }

      const nodeInputs: Record<string, unknown> = { ...params.triggerInput };
      for (const edge of incoming) {
        if (outputs.has(edge.source)) {
          nodeInputs[edge.source] = outputs.get(edge.source);
        }
      }

      try {
        let output: unknown = nodeInputs;
        switch (node.type) {
          case "TRIGGER_MANUAL":
          case "TRIGGER_SCHEDULE":
          case "TRIGGER_EVENT":
            output = params.triggerInput;
            break;
          case "AI_GENERATE":
            output = await this.ports.runAiNode({ node, inputs: nodeInputs });
            break;
          case "AGENT_SPECIALIST":
            output = await this.ports.runSpecialistNode({ node, inputs: nodeInputs });
            break;
          case "TOOL_CALL":
          case "MCP_TOOL": {
            const toolRes = await this.ports.runToolNode({ node, inputs: nodeInputs });
            if (toolRes.status === "WAITING_FOR_APPROVAL") {
              records.push({
                nodeKey: node.key,
                nodeType: node.type,
                status: "WAITING_FOR_APPROVAL",
                ...(toolRes.approvalId ? { approvalId: toolRes.approvalId } : {}),
              });
              return {
                status: "WAITING_FOR_APPROVAL",
                nodeRecords: records,
                finalOutput: lastOutput,
                ...(toolRes.approvalId ? { pendingApprovalId: toolRes.approvalId } : {}),
              };
            }
            if (toolRes.status === "DENIED") {
              throw new Error(toolRes.reason ?? `Tool node '${node.key}' denied by policy.`);
            }
            output = toolRes.output;
            break;
          }
          case "KNOWLEDGE_SEARCH":
            output = await this.ports.runKnowledgeSearch({ node, inputs: nodeInputs });
            break;
          case "LOGIC_CONDITION":
          case "LOGIC_BRANCH": {
            const passed = evaluateCondition(node.config, nodeInputs);
            branchDecisions.set(node.key, passed);
            output = { conditionPassed: passed };
            break;
          }
          case "LOGIC_LOOP": {
            const maxIterations = Math.min(20, Math.max(1, Number(node.config.maxIterations ?? 1)));
            const items = Array.isArray(node.config.items)
              ? node.config.items.slice(0, maxIterations)
              : Array.from({ length: maxIterations }, (_, i) => i);
            output = { iterationsExecuted: items.length, items };
            break;
          }
          case "LOGIC_DELAY": {
            const delayMs = Math.min(5000, Math.max(0, Number(node.config.delayMs ?? 0)));
            if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
            output = { delayedMs: delayMs };
            break;
          }
          case "LOGIC_MERGE":
            output = nodeInputs;
            break;
          case "OUTPUT_SAVE_PROJECT":
            output = this.ports.saveProjectResult
              ? await this.ports.saveProjectResult({ node, inputs: nodeInputs })
              : { saved: true, inputs: nodeInputs };
            break;
          case "OUTPUT_TEXT":
          case "OUTPUT_REPORT":
          case "OUTPUT_NOTIFICATION":
            output = {
              template: typeof node.config.template === "string" ? node.config.template : "",
              inputs: nodeInputs,
            };
            break;
        }

        outputs.set(node.key, output);
        lastOutput = output;
        records.push({
          nodeKey: node.key,
          nodeType: node.type,
          status: "SUCCEEDED",
          output,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Workflow node failed";
        records.push({
          nodeKey: node.key,
          nodeType: node.type,
          status: "FAILED",
          errorMessage: msg,
        });
        return {
          status: "FAILED",
          nodeRecords: records,
          finalOutput: lastOutput,
          errorMessage: msg,
        };
      }
    }

    return {
      status: "COMPLETED",
      nodeRecords: records,
      finalOutput: lastOutput,
    };
  }
}
