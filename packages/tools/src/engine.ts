import { appError } from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionStatus,
  ToolPolicyEvaluationInput,
} from "./types.js";
import { sanitizeAndBoundToolOutput, stripPrototypeKeys } from "./validation.js";
import { computeApprovalRequestHash, evaluateToolPermission, verifyApprovalRequestHash } from "./policy.js";

const VALID_TRANSITIONS: Record<ToolExecutionStatus, ReadonlySet<ToolExecutionStatus>> = {
  REQUESTED: new Set(["VALIDATING", "DENIED", "CANCELLED"]),
  VALIDATING: new Set(["AWAITING_APPROVAL", "AUTHORIZED", "DENIED", "FAILED", "CANCELLED"]),
  AWAITING_APPROVAL: new Set(["AUTHORIZED", "DENIED", "EXPIRED", "CANCELLED"]),
  AUTHORIZED: new Set(["QUEUED", "RUNNING", "CANCELLED"]),
  QUEUED: new Set(["RUNNING", "CANCELLED", "EXPIRED"]),
  RUNNING: new Set(["SUCCEEDED", "FAILED", "CANCELLED", "TIMED_OUT"]),
  SUCCEEDED: new Set(),
  FAILED: new Set(),
  CANCELLED: new Set(),
  TIMED_OUT: new Set(),
  DENIED: new Set(),
  EXPIRED: new Set(),
};

export const canTransitionToolStatus = (
  from: ToolExecutionStatus,
  to: ToolExecutionStatus,
): boolean => VALID_TRANSITIONS[from].has(to);

export const assertToolTransition = (
  from: ToolExecutionStatus,
  to: ToolExecutionStatus,
): void => {
  if (!canTransitionToolStatus(from, to)) {
    throw appError(
      "CONFLICT",
      `Illegal tool execution transition from '${from}' to '${to}'.`,
      409,
    );
  }
};

export interface VerifiedApprovalRecord {
  readonly id: string;
  readonly status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED";
  readonly requestHash: string;
  readonly policyVersion: number;
  readonly expiresAt: Date;
}

export interface ExecuteToolParams {
  readonly tool: ToolDefinition;
  readonly rawArgs: unknown;
  readonly context: ToolExecutionContext;
  readonly policyInput: Omit<ToolPolicyEvaluationInput, "tool" | "userId" | "workspaceId" | "organizationId" | "projectId" | "rbacPermissions">;
  readonly approval?: VerifiedApprovalRecord;
  readonly maxOutputBytes?: number;
  readonly runner: (validatedArgs: unknown, context: ToolExecutionContext) => Promise<unknown>;
  readonly logger: AppLogger;
}

export type EngineExecutionOutcome =
  | {
      readonly status: "SUCCEEDED";
      readonly output: unknown;
      readonly serializedOutput: string;
      readonly truncated: boolean;
      readonly durationMs: number;
    }
  | {
      readonly status: "AWAITING_APPROVAL";
      readonly requestHash: string;
      readonly policyVersion: number;
      readonly sanitizedArgs: unknown;
      readonly reason: string;
    }
  | {
      readonly status: "DENIED" | "EXPIRED" | "CANCELLED" | "TIMED_OUT" | "FAILED";
      readonly errorCode: string;
      readonly errorMessage: string;
      readonly durationMs: number;
    };

/**
 * Centralized tool execution pipeline validating:
 * 1. Cancellation state
 * 2. Zod input schema & prototype stripping
 * 3. Server-side RBAC + Org + Workspace + User policy evaluation
 * 4. Cryptographic approval hash verification (when approval required)
 * 5. Timeout-bounded execution + Zod output validation + secret redaction
 */
export class ToolExecutionEngine {
  public async execute(params: ExecuteToolParams): Promise<EngineExecutionOutcome> {
    const startMs = Date.now();
    const { tool, context, logger } = params;

    if (context.signal?.aborted) {
      return {
        status: "CANCELLED",
        errorCode: "TOOL_CANCELLED",
        errorMessage: "Tool execution was cancelled prior to dispatch.",
        durationMs: 0,
      };
    }

    // 1. Validate & strip untrusted input
    const cleanInput = stripPrototypeKeys(params.rawArgs ?? {});
    const inputCheck = tool.inputSchema.safeParse(cleanInput);
    if (!inputCheck.success) {
      return {
        status: "FAILED",
        errorCode: "TOOL_INPUT_INVALID",
        errorMessage: inputCheck.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        durationMs: Date.now() - startMs,
      };
    }
    const validatedArgs = inputCheck.data;

    // 2. Policy evaluation (server-side RBAC & hierarchy)
    const policyDecision = evaluateToolPermission({
      tool,
      userId: context.userId,
      workspaceId: context.workspaceId,
      organizationId: context.organizationId,
      projectId: context.projectId,
      rbacPermissions: context.permissions,
      ...params.policyInput,
    });

    if (policyDecision.decision === "DENY") {
      logger.warn(
        {
          toolId: tool.id,
          workspaceId: context.workspaceId,
          userId: context.userId,
          correlationId: context.correlationId,
          reason: policyDecision.reason,
        },
        "tool_execution_denied_by_policy",
      );
      return {
        status: "DENIED",
        errorCode: "TOOL_POLICY_DENIED",
        errorMessage: policyDecision.reason,
        durationMs: Date.now() - startMs,
      };
    }

    // 3. Approval gate
    const bindingPayload = {
      toolId: tool.id,
      mcpServerId: tool.mcpServerId ?? null,
      args: validatedArgs,
      workspaceId: context.workspaceId,
      userId: context.userId,
      agentRunId: context.agentRunId ?? null,
      policyVersion: policyDecision.policyVersion,
    };

    if (policyDecision.decision === "ASK") {
      if (!params.approval) {
        return {
          status: "AWAITING_APPROVAL",
          requestHash: computeApprovalRequestHash(bindingPayload),
          policyVersion: policyDecision.policyVersion,
          sanitizedArgs: validatedArgs,
          reason: policyDecision.reason,
        };
      }

      if (params.approval.status === "REJECTED" || params.approval.status === "CANCELLED") {
        return {
          status: "DENIED",
          errorCode: "APPROVAL_REJECTED",
          errorMessage: `Tool approval was ${params.approval.status.toLowerCase()}.`,
          durationMs: Date.now() - startMs,
        };
      }

      if (params.approval.status === "EXPIRED" || params.approval.expiresAt.getTime() <= Date.now()) {
        return {
          status: "EXPIRED",
          errorCode: "APPROVAL_EXPIRED",
          errorMessage: "Tool approval expired prior to execution.",
          durationMs: Date.now() - startMs,
        };
      }

      if (params.approval.status !== "APPROVED") {
        return {
          status: "AWAITING_APPROVAL",
          requestHash: params.approval.requestHash,
          policyVersion: params.approval.policyVersion,
          sanitizedArgs: validatedArgs,
          reason: "Approval is still pending user confirmation.",
        };
      }

      const hashValid = verifyApprovalRequestHash(params.approval.requestHash, {
        ...bindingPayload,
        policyVersion: params.approval.policyVersion,
      });

      if (!hashValid || params.approval.policyVersion !== policyDecision.policyVersion) {
        logger.warn(
          {
            toolId: tool.id,
            approvalId: params.approval.id,
            workspaceId: context.workspaceId,
            correlationId: context.correlationId,
          },
          "tool_approval_integrity_mismatch",
        );
        return {
          status: "DENIED",
          errorCode: "APPROVAL_INTEGRITY_FAILED",
          errorMessage: "Approval binding does not match validated arguments or active policy.",
          durationMs: Date.now() - startMs,
        };
      }
    }

    // 4. Timeout & AbortSignal-bounded execution
    const timeoutMs = Math.max(
      500,
      Math.min(tool.timeoutMs, params.policyInput.workspaceRule?.maxTimeoutMs ?? tool.timeoutMs),
    );
    const localAbort = new AbortController();
    const onParentAbort = () => localAbort.abort();
    context.signal?.addEventListener("abort", onParentAbort, { once: true });

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const execContext: ToolExecutionContext = { ...context, signal: localAbort.signal };
      const rawOutput = await Promise.race([
        params.runner(validatedArgs, execContext),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            localAbort.abort();
            reject(appError("TOOL_TIMEOUT", `Tool '${tool.id}' timed out after ${timeoutMs}ms.`, 504));
          }, timeoutMs);
        }),
      ]);

      // 5. Validate, redact secrets, and bound output size
      const bounded = sanitizeAndBoundToolOutput(rawOutput, params.maxOutputBytes);
      const outCheck = tool.outputSchema.safeParse(bounded.value);
      const finalValue = outCheck.success ? outCheck.data : bounded.value;

      return {
        status: "SUCCEEDED",
        output: finalValue,
        serializedOutput: bounded.serializedText,
        truncated: bounded.truncated,
        durationMs: Date.now() - startMs,
      };
    } catch (err) {
      if (context.signal?.aborted) {
        return {
          status: "CANCELLED",
          errorCode: "TOOL_CANCELLED",
          errorMessage: "Tool execution was cancelled.",
          durationMs: Date.now() - startMs,
        };
      }
      const errObj = err && typeof err === "object" ? (err as { code?: unknown; message?: unknown }) : null;
      const message =
        err instanceof Error
          ? err.message
          : typeof errObj?.message === "string"
            ? errObj.message
            : "Tool execution failed.";
      const isTimeout = errObj?.code === "TOOL_TIMEOUT" || message.includes("timed out");
      return {
        status: isTimeout ? "TIMED_OUT" : "FAILED",
        errorCode: isTimeout ? "TOOL_TIMEOUT" : "TOOL_EXECUTION_FAILED",
        errorMessage: message,
        durationMs: Date.now() - startMs,
      };
    } finally {
      if (timer) clearTimeout(timer);
      context.signal?.removeEventListener("abort", onParentAbort);
    }
  }
}
