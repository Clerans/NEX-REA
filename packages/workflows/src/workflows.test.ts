import { describe, expect, it } from "vitest";
import {
  WorkflowExecutionEngine,
  computeNextRunAt,
  computeScheduleSlotKey,
  parseCronExpression,
  validateTimezone,
  validateWorkflowGraph,
} from "./index.js";

describe("@nexvision/workflows DAG, Loops & Scheduler", () => {
  it("detects graph cycles and enforces bounded LOGIC_LOOP maxIterations", () => {
    const cyclic = validateWorkflowGraph(
      [
        { key: "a", type: "TRIGGER_MANUAL", label: "Start", config: {} },
        { key: "b", type: "AI_GENERATE", label: "Step B", config: {} },
      ],
      [
        { id: "e1", source: "a", target: "b" },
        { id: "e2", source: "b", target: "a" },
      ],
    );
    expect(cyclic.valid).toBe(false);
    expect(cyclic.errors.some((e) => /cycle/i.test(e))).toBe(true);

    const badLoop = validateWorkflowGraph(
      [{ key: "loop1", type: "LOGIC_LOOP", label: "Loop", config: { maxIterations: 99 } }],
      [],
    );
    expect(badLoop.valid).toBe(false);
  });

  it("executes conditional DAG workflows and pauses cleanly when a tool requires approval", async () => {
    const engine = new WorkflowExecutionEngine({
      runAiNode: async ({ inputs }) => ({ text: `Analyzed: ${String(inputs.topic ?? "")}` }),
      runSpecialistNode: async () => ({ summary: "ok" }),
      runToolNode: async () => ({ status: "WAITING_FOR_APPROVAL", approvalId: "apr-123" }),
      runKnowledgeSearch: async () => ({ hits: [] }),
    });

    const res = await engine.execute({
      nodes: [
        { key: "trig", type: "TRIGGER_MANUAL", label: "Trigger", config: {} },
        { key: "ai", type: "AI_GENERATE", label: "AI", config: {} },
        { key: "tool", type: "TOOL_CALL", label: "Tool", config: {} },
      ],
      edges: [
        { id: "e1", source: "trig", target: "ai" },
        { id: "e2", source: "ai", target: "tool" },
      ],
      triggerInput: { topic: "Phase 6" },
    });

    expect(res.status).toBe("WAITING_FOR_APPROVAL");
    expect(res.pendingApprovalId).toBe("apr-123");
    expect(res.nodeRecords.map((r) => r.status)).toEqual(["SUCCEEDED", "SUCCEEDED", "WAITING_FOR_APPROVAL"]);
  });

  it("validates cron expressions, timezones, nextRunAt, and slot deduplication keys", () => {
    expect(() => parseCronExpression("*/15 9 * * 1-5")).not.toThrow();
    expect(() => parseCronExpression("99 * * * *")).toThrow();
    expect(() => validateTimezone("Asia/Colombo")).not.toThrow();
    expect(() => validateTimezone("Invalid/Zone")).toThrow();

    const next = computeNextRunAt({
      triggerType: "CRON",
      cronExpression: "30 14 * * *",
      timezone: "UTC",
      fromDate: new Date("2026-12-13T10:00:00Z"),
    });
    expect(next?.toISOString()).toBe("2026-12-13T14:30:00.000Z");
    expect(computeScheduleSlotKey("sch-1", next!)).toBe(computeScheduleSlotKey("sch-1", next!));
  });
});
