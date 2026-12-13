import { createHash } from "node:crypto";
import type { AppLogger } from "@nexvision/observability";
import type { CanonicalMessage, ContentBlock, NormalizedUsage, ToolDefinition as ProviderToolDef } from "@nexvision/providers";
import type { ModelRegistry, ModelRouter } from "@nexvision/routing";
import { appError } from "@nexvision/shared";
import { ToolExecutionEngine, type ToolDefinition } from "@nexvision/tools";
import { AgentBudgetTracker } from "./budget.js";
import { isTerminalAgentStatus } from "./fsm.js";
import { buildAgentSystemPrompt, wrapUntrustedToolOutput } from "./promptBoundary.js";
import type {
  AgentEventPublisher,
  AgentExecutionStatusResult,
  AgentPendingToolCall,
  AgentPersistencePort,
  AgentRunStatus,
  RunExecutionParams,
} from "./types.js";

const DEFAULT_APPROVAL_TTL_MS = 15 * 60_000;
const LOOP_DETECTION_THRESHOLD = 3;

const fingerprintCall = (name: string, args: unknown): string =>
  createHash("sha256").update(`${name}:${JSON.stringify(args ?? {})}`).digest("hex").slice(0, 16);

export class AgentOrchestrator {
  private readonly toolEngine = new ToolExecutionEngine();

  constructor(
    private readonly persistence: AgentPersistencePort,
    private readonly router: ModelRouter,
    private readonly modelRegistry: ModelRegistry,
    private readonly publisher: AgentEventPublisher,
    private readonly logger: AppLogger,
  ) {}

  private async emit(
    runId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const saved = await this.persistence.appendEvent(runId, eventType, payload);
    await this.publisher.publish(runId, saved);
  }

  public async executeRun(params: RunExecutionParams): Promise<AgentExecutionStatusResult> {
    const run = await this.persistence.getRun(params.runId);
    if (!run) {
      throw appError("NOT_FOUND", `Agent run '${params.runId}' not found.`, 404);
    }
    if (isTerminalAgentStatus(run.status)) {
      return {
        runId: run.id,
        status: run.status,
        finalResponse: run.finalResponse,
        pendingApprovalIds: [],
        errorCode: run.errorCode,
        errorMessage: run.errorMessage,
      };
    }

    const budgetRow = await this.persistence.getBudget(run.id);
    if (!budgetRow) {
      throw appError("INTERNAL_ERROR", `Missing execution budget for run '${run.id}'.`, 500);
    }

    const budget = new AgentBudgetTracker(budgetRow.config, budgetRow.usage);
    const initialSnapshot = run.stateSnapshotJson;
    let messages: CanonicalMessage[] = initialSnapshot
      ? [...initialSnapshot.messages]
      : [{ role: "user", content: [{ type: "text", text: run.taskPrompt }] }];
    const recentFingerprints: string[] = initialSnapshot ? [...initialSnapshot.recentCallFingerprints] : [];
    const systemContext = initialSnapshot?.systemContext;

    const terminate = async (
      status: Extract<AgentRunStatus, "COMPLETED" | "FAILED" | "CANCELLED" | "TIMED_OUT" | "BUDGET_EXCEEDED">,
      opts: { finalResponse?: string | null; errorCode?: string; errorMessage?: string },
    ): Promise<AgentExecutionStatusResult> => {
      await this.persistence.updateBudgetUsage(run.id, budget.snapshot());
      await this.persistence.updateRun(run.id, {
        status,
        finalResponse: opts.finalResponse ?? run.finalResponse,
        stateSnapshotJson: {
          messages,
          pendingCalls: [],
          recentCallFingerprints: recentFingerprints.slice(-20),
          ...(systemContext ? { systemContext } : {}),
        },
        errorCode: opts.errorCode ?? null,
        errorMessage: opts.errorMessage ?? null,
        completedAt: new Date(),
      });
      await this.emit(run.id, status === "COMPLETED" ? "run.completed" : "run.failed", {
        runId: run.id,
        status,
        ...(opts.finalResponse ? { finalResponse: opts.finalResponse } : {}),
        ...(opts.errorCode ? { errorCode: opts.errorCode } : {}),
        ...(opts.errorMessage ? { errorMessage: opts.errorMessage } : {}),
      });
      return {
        runId: run.id,
        status,
        finalResponse: opts.finalResponse ?? null,
        pendingApprovalIds: [],
        ...(opts.errorCode ? { errorCode: opts.errorCode } : {}),
        ...(opts.errorMessage ? { errorMessage: opts.errorMessage } : {}),
      };
    };

    try {
      await this.persistence.updateRun(run.id, {
        status: "RUNNING",
        ...(run.startedAt ? {} : { startedAt: new Date() }),
      });
      await this.emit(run.id, "run.status", { runId: run.id, status: "RUNNING" });

      // Step 0 recovery: If resuming after WAITING_FOR_APPROVAL, finish pending tool calls first
      if (initialSnapshot && initialSnapshot.pendingCalls.length > 0) {
        const toolCtx = await params.resolveToolContext();
        const authorizedMap = new Map<string, ToolDefinition>(
          toolCtx.authorizedTools.map((a) => [a.tool.id, a.tool]),
        );

        const resumedResultBlocks: ContentBlock[] = [];
        for (const pending of initialSnapshot.pendingCalls) {
          if (params.signal?.aborted) {
            return terminate("CANCELLED", { errorCode: "CANCELLED", errorMessage: "Agent run cancelled." });
          }

          const approval = await this.persistence.getApproval(pending.approvalId);
          if (!approval || approval.status === "PENDING") {
            await this.persistence.updateRun(run.id, { status: "WAITING_FOR_APPROVAL" });
            return {
              runId: run.id,
              status: "WAITING_FOR_APPROVAL",
              finalResponse: null,
              pendingApprovalIds: [pending.approvalId],
            };
          }

          const toolDef = authorizedMap.get(pending.toolId);
          if (!toolDef) {
            await this.persistence.updateToolExecution(pending.executionId, {
              status: "DENIED",
              errorCode: "TOOL_POLICY_DENIED",
              errorMessage: "Tool authorization was revoked prior to execution.",
              completedAt: new Date(),
            });
            resumedResultBlocks.push({
              type: "tool_result",
              toolUseId: pending.callId,
              content: "Execution denied: tool permission is no longer active.",
              isError: true,
            });
            continue;
          }

          const wsRule = toolCtx.workspaceRulesByToolId.get(toolDef.id);
          const execRes = await this.toolEngine.execute({
            tool: toolDef,
            rawArgs: pending.args,
            context: {
              userId: run.createdById,
              workspaceId: run.workspaceId,
              organizationId: run.organizationId,
              projectId: run.projectId,
              agentRunId: run.id,
              ...(run.conversationId ? { conversationId: run.conversationId } : {}),
              permissions: params.rbacPermissions,
              correlationId: params.correlationId,
              ...(params.signal ? { signal: params.signal } : {}),
            },
            policyInput: {
              orgRules: toolCtx.orgRules,
              ...(wsRule ? { workspaceRule: wsRule } : {}),
              workspaceHasAllowlist: toolCtx.workspaceHasAllowlist,
              userRules: toolCtx.userRules,
            },
            approval,
            maxOutputBytes: budgetRow.config.maxToolOutputBytes,
            runner: (validatedArgs, execCtx) => toolCtx.executeToolFn(toolDef, validatedArgs, execCtx),
            logger: this.logger,
          });

          await this.persistence.updateToolExecution(pending.executionId, {
            status: execRes.status,
            ...(execRes.status === "SUCCEEDED"
              ? { outputJson: execRes.output as unknown, completedAt: new Date(), durationMs: execRes.durationMs }
              : execRes.status !== "AWAITING_APPROVAL"
                ? { errorCode: execRes.errorCode, errorMessage: execRes.errorMessage, completedAt: new Date(), durationMs: execRes.durationMs }
                : {}),
          });

          await this.emit(run.id, "tool.completed", {
            runId: run.id,
            toolId: toolDef.id,
            toolName: toolDef.name,
            executionId: pending.executionId,
            status: execRes.status,
          });

          resumedResultBlocks.push({
            type: "tool_result",
            toolUseId: pending.callId,
            content:
              execRes.status === "SUCCEEDED"
                ? wrapUntrustedToolOutput(toolDef.name, execRes.serializedOutput)
                : `Tool execution failed (${execRes.status}): ${"errorMessage" in execRes ? execRes.errorMessage : "approval denied"}`,
            isError: execRes.status !== "SUCCEEDED",
          });
        }

        if (resumedResultBlocks.length > 0) {
          messages.push({ role: "tool", content: resumedResultBlocks });
        }
      }

      let currentStep = run.currentStep;

      // Bounded Orchestration Loop
      for (;;) {
        if (params.signal?.aborted) {
          return terminate("CANCELLED", { errorCode: "CANCELLED", errorMessage: "Cancelled by user." });
        }

        const stepViolation = budget.checkBeforeStep();
        if (stepViolation) {
          return terminate(stepViolation.terminalStatus, {
            errorCode: stepViolation.code,
            errorMessage: stepViolation.message,
          });
        }

        const modelViolation = budget.checkBeforeModelCall();
        if (modelViolation) {
          return terminate(modelViolation.terminalStatus, {
            errorCode: modelViolation.code,
            errorMessage: modelViolation.message,
          });
        }

        currentStep += 1;
        budget.incrementStep();
        await this.persistence.updateRun(run.id, { currentStep });
        await this.emit(run.id, "step.started", { runId: run.id, stepIndex: currentStep });

        // Re-evaluate authorized tools each turn (catches live permission revocations)
        const toolCtx = await params.resolveToolContext();
        const authorizedByName = new Map<string, ToolDefinition>();
        const providerTools: ProviderToolDef[] = [];
        for (const item of toolCtx.authorizedTools) {
          authorizedByName.set(item.tool.name, item.tool);
          authorizedByName.set(item.tool.id, item.tool);
          providerTools.push({
            name: item.tool.name,
            description: item.tool.description,
            inputSchema: item.tool.inputJsonSchema as Record<string, unknown>,
          });
        }

        // Route & execute model turn via pre-stream resilient router
        const candidates = await this.router.selectCandidates(params.routing);
        const stepStart = Date.now();
        let accumulatedText = "";
        const proposedCalls: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];
        let turnUsage: NormalizedUsage = {
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        };
        let usedCandidate = candidates[0]!;

        for await (const { candidate, event } of this.router.streamWithRouting({
          routing: params.routing,
          chatRequest: {
            systemPrompt: buildAgentSystemPrompt(systemContext),
            messages,
            ...(providerTools.length > 0 ? { tools: providerTools } : {}),
            maxTokens: 2048,
          },
          resolveCredentials: params.resolveCredentials,
          ...(params.signal ? { signal: params.signal } : {}),
        })) {
          usedCandidate = candidate;
          if (event.type === "text.delta") {
            accumulatedText += event.delta;
            await this.emit(run.id, "text.delta", { runId: run.id, stepIndex: currentStep, delta: event.delta });
          } else if (event.type === "tool_call.done") {
            proposedCalls.push({
              id: event.id,
              name: event.name,
              input: event.input,
            });
          } else if (event.type === "usage") {
            turnUsage = event.usage;
          } else if (event.type === "error") {
            throw event.error;
          }
        }

        const modelDescriptor = this.modelRegistry.get(usedCandidate.provider, usedCandidate.modelId);
        const postUsageViolation = budget.recordModelCall(turnUsage, modelDescriptor?.pricingMicros);
        await this.persistence.updateRun(run.id, {
          providerSlug: usedCandidate.provider,
          modelId: usedCandidate.modelId,
        });
        await this.persistence.updateBudgetUsage(run.id, budget.snapshot());

        await this.persistence.appendStep({
          runId: run.id,
          stepIndex: currentStep,
          stepType: proposedCalls.length > 0 ? "MODEL_TOOL_PROPOSAL" : "MODEL_FINAL_RESPONSE",
          status: "COMPLETED",
          modelCallsUsed: 1,
          inputTokens: turnUsage.inputTokens,
          outputTokens: turnUsage.outputTokens,
          payloadJson: {
            provider: usedCandidate.provider,
            model: usedCandidate.modelId,
            textPreview: accumulatedText.slice(0, 500),
            proposedToolNames: proposedCalls.map((c) => c.name),
          },
          durationMs: Date.now() - stepStart,
        });

        if (postUsageViolation) {
          return terminate(postUsageViolation.terminalStatus, {
            errorCode: postUsageViolation.code,
            errorMessage: postUsageViolation.message,
          });
        }

        // No tools proposed -> Final answer reached!
        if (proposedCalls.length === 0) {
          const finalResp = accumulatedText.trim() || "Task completed with no additional output.";
          messages.push({ role: "assistant", content: [{ type: "text", text: finalResp }] });
          return terminate("COMPLETED", { finalResponse: finalResp });
        }

        // Persist assistant tool proposal blocks cleanly
        const assistantBlocks: ContentBlock[] = [];
        if (accumulatedText) assistantBlocks.push({ type: "text", text: accumulatedText });
        for (const c of proposedCalls) {
          assistantBlocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
        }
        messages.push({ role: "assistant", content: assistantBlocks });

        const immediateToolResults: ContentBlock[] = [];
        const awaitingApprovalCalls: AgentPendingToolCall[] = [];
        const pendingApprovalIds: string[] = [];

        for (const call of proposedCalls) {
          const toolViolation = budget.checkBeforeToolCall();
          if (toolViolation) {
            return terminate(toolViolation.terminalStatus, {
              errorCode: toolViolation.code,
              errorMessage: toolViolation.message,
            });
          }

          // Infinite loop breaker on identical consecutive calls
          const fp = fingerprintCall(call.name, call.input);
          recentFingerprints.push(fp);
          const tail = recentFingerprints.slice(-LOOP_DETECTION_THRESHOLD);
          if (tail.length === LOOP_DETECTION_THRESHOLD && tail.every((x) => x === fp)) {
            return terminate("FAILED", {
              errorCode: "LOOP_DETECTED",
              errorMessage: `Terminated repetitive identical tool invocation loop for '${call.name}'.`,
            });
          }

          const toolDef = authorizedByName.get(call.name);
          if (!toolDef) {
            immediateToolResults.push({
              type: "tool_result",
              toolUseId: call.id,
              content: `Denied: tool '${call.name}' is not registered or not authorized in this workspace.`,
              isError: true,
            });
            await this.emit(run.id, "tool.completed", {
              runId: run.id,
              toolName: call.name,
              status: "DENIED",
              reason: "Tool not registered or unauthorized",
            });
            continue;
          }

          budget.incrementToolCall();
          const execIdempotency = `${run.id}:s${currentStep}:${call.id}`;
          const { record: execRow, existed } = await this.persistence.findOrCreateToolExecution({
            workspaceId: run.workspaceId,
            organizationId: run.organizationId,
            projectId: run.projectId,
            agentRunId: run.id,
            conversationId: run.conversationId,
            requestedById: run.createdById,
            toolId: toolDef.id,
            mcpServerId: toolDef.mcpServerId ?? null,
            idempotencyKey: execIdempotency,
            inputJson: call.input,
          });

          // Recovery guard: Never re-execute side-effecting calls if already recorded
          if (existed && execRow.status === "SUCCEEDED") {
            immediateToolResults.push({
              type: "tool_result",
              toolUseId: call.id,
              content: wrapUntrustedToolOutput(toolDef.name, JSON.stringify(execRow.outputJson ?? null)),
              isError: false,
            });
            continue;
          }

          await this.emit(run.id, "tool.requested", {
            runId: run.id,
            executionId: execRow.id,
            toolId: toolDef.id,
            toolName: toolDef.name,
            riskLevel: toolDef.riskLevel,
          });

          const wsRule = toolCtx.workspaceRulesByToolId.get(toolDef.id);
          const execRes = await this.toolEngine.execute({
            tool: toolDef,
            rawArgs: call.input,
            context: {
              userId: run.createdById,
              workspaceId: run.workspaceId,
              organizationId: run.organizationId,
              projectId: run.projectId,
              agentRunId: run.id,
              ...(run.conversationId ? { conversationId: run.conversationId } : {}),
              permissions: params.rbacPermissions,
              correlationId: params.correlationId,
              ...(params.signal ? { signal: params.signal } : {}),
            },
            policyInput: {
              orgRules: toolCtx.orgRules,
              ...(wsRule ? { workspaceRule: wsRule } : {}),
              workspaceHasAllowlist: toolCtx.workspaceHasAllowlist,
              userRules: toolCtx.userRules,
            },
            maxOutputBytes: budgetRow.config.maxToolOutputBytes,
            runner: (validatedArgs, execCtx) => toolCtx.executeToolFn(toolDef, validatedArgs, execCtx),
            logger: this.logger,
          });

          if (execRes.status === "AWAITING_APPROVAL") {
            const expiresAt = new Date(Date.now() + DEFAULT_APPROVAL_TTL_MS);
            const approval = await this.persistence.createApprovalRequest({
              workspaceId: run.workspaceId,
              agentRunId: run.id,
              toolExecutionId: execRow.id,
              requestedById: run.createdById,
              toolId: toolDef.id,
              toolName: toolDef.name,
              mcpServerId: toolDef.mcpServerId ?? null,
              riskLevel: toolDef.riskLevel,
              argumentsJson: execRes.sanitizedArgs,
              actionSummary: `Execute ${toolDef.name} (${toolDef.riskLevel} risk)`,
              expectedImpact: toolDef.expectedImpact ?? toolDef.description,
              requestHash: execRes.requestHash,
              policyVersion: execRes.policyVersion,
              expiresAt,
            });
            await this.persistence.updateToolExecution(execRow.id, {
              status: "AWAITING_APPROVAL",
              approvalId: approval.id,
            });
            await this.emit(run.id, "approval.required", {
              runId: run.id,
              approvalId: approval.id,
              executionId: execRow.id,
              toolId: toolDef.id,
              toolName: toolDef.name,
              riskLevel: toolDef.riskLevel,
              arguments: execRes.sanitizedArgs,
              expiresAt: expiresAt.toISOString(),
            });

            pendingApprovalIds.push(approval.id);
            awaitingApprovalCalls.push({
              callId: call.id,
              toolId: toolDef.id,
              toolName: toolDef.name,
              args: execRes.sanitizedArgs as Record<string, unknown>,
              executionId: execRow.id,
              approvalId: approval.id,
              stepIndex: currentStep,
            });
            continue;
          }

          await this.persistence.updateToolExecution(execRow.id, {
            status: execRes.status,
            ...(execRes.status === "SUCCEEDED"
              ? { outputJson: execRes.output as unknown, completedAt: new Date(), durationMs: execRes.durationMs }
              : {
                  errorCode: execRes.errorCode,
                  errorMessage: execRes.errorMessage,
                  completedAt: new Date(),
                  durationMs: execRes.durationMs,
                }),
          });

          await this.persistence.appendStep({
            runId: run.id,
            stepIndex: currentStep,
            stepType: "TOOL_EXECUTION",
            status: execRes.status,
            modelCallsUsed: 0,
            inputTokens: 0,
            outputTokens: 0,
            toolExecutionId: execRow.id,
            payloadJson: { toolId: toolDef.id, toolName: toolDef.name, status: execRes.status },
            durationMs: execRes.durationMs,
          });

          await this.emit(run.id, "tool.completed", {
            runId: run.id,
            executionId: execRow.id,
            toolId: toolDef.id,
            toolName: toolDef.name,
            status: execRes.status,
          });

          immediateToolResults.push({
            type: "tool_result",
            toolUseId: call.id,
            content:
              execRes.status === "SUCCEEDED"
                ? wrapUntrustedToolOutput(toolDef.name, execRes.serializedOutput)
                : `Tool failed (${execRes.status}): ${execRes.errorMessage}`,
            isError: execRes.status !== "SUCCEEDED",
          });
        }

        if (immediateToolResults.length > 0 && awaitingApprovalCalls.length === 0) {
          messages.push({ role: "tool", content: immediateToolResults });
        }

        if (awaitingApprovalCalls.length > 0) {
          // Persist partial results + pause run cleanly awaiting human approval
          if (immediateToolResults.length > 0) {
            messages.push({ role: "tool", content: immediateToolResults });
          }
          await this.persistence.updateBudgetUsage(run.id, budget.snapshot());
          await this.persistence.updateRun(run.id, {
            status: "WAITING_FOR_APPROVAL",
            currentStep,
            stateSnapshotJson: {
              messages,
              pendingCalls: awaitingApprovalCalls,
              recentCallFingerprints: recentFingerprints.slice(-20),
              ...(systemContext ? { systemContext } : {}),
            },
          });
          await this.emit(run.id, "run.status", {
            runId: run.id,
            status: "WAITING_FOR_APPROVAL",
            pendingApprovalIds,
          });
          return {
            runId: run.id,
            status: "WAITING_FOR_APPROVAL",
            finalResponse: null,
            pendingApprovalIds,
          };
        }

        await this.emit(run.id, "step.completed", { runId: run.id, stepIndex: currentStep });
      }
    } catch (err) {
      if (params.signal?.aborted) {
        return terminate("CANCELLED", { errorCode: "CANCELLED", errorMessage: "Agent run cancelled." });
      }
      const message = err instanceof Error ? err.message : "Agent execution failed.";
      return terminate("FAILED", { errorCode: "AGENT_EXECUTION_FAILED", errorMessage: message });
    }
  }
}
