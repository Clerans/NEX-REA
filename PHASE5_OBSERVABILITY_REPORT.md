# NEXVISION AI — Phase 5 Observability & Auditability Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** December 13, 2026

---

## 1. Persistent Execution & Audit Architecture

Phase 5 traces every agent run, step, tool call, approval decision, and security violation across structured logs, immutable PostgreSQL records, SSE event streams, and workspace analytics endpoints.

### Database Persistence Tables (`20261213084146_add_phase5_tools_mcp_agents`)
- **Agent Lifecycle (`agent_runs`, `agent_steps`, `agent_run_events`, `agent_execution_budgets`):** Stores run status transitions, sequential `sequence` event payloads for SSE `Last-Event-ID` replay, step reasoning/action summaries, and `BigInt` pico-USD budget counters (`usedInputTokens`, `usedOutputTokens`, `usedCostPicoUsd`, `usedSteps`, `usedToolCalls`, `usedModelCalls`).
- **Tool Executions (`tool_executions`, `tool_execution_events`):** Captures `ToolExecutionStatus` transitions (`REQUESTED` → `VALIDATING` → `AWAITING_APPROVAL` → `AUTHORIZED` → `RUNNING` → `SUCCEEDED` / `FAILED` / `CANCELLED` / `TIMED_OUT` / `DENIED`), server-side identity (`userId`, `workspaceId`, `organizationId`, `projectId`, `mcpServerId`, `approvalId`), validated arguments, redacted outputs, and exact `durationMs`.
- **Human Approvals (`tool_approvals`, `approval_decisions`):** Immutable audit trail recording canonical SHA-256 `requestHash`, risk tier, expiration, and signed actor/reason decisions.
- **Security & Policy Events (`audit_logs`):** Logs security events including `approval.integrity_mismatch` and `tool.policy_denied`, cross-workspace access denials, MCP server mutations, and approval approvals/rejections without recording raw credentials or tokens.

---

## 2. Live Workspace Metrics Endpoint

`GET /api/v1/workspaces/:workspaceId/agents/metrics` (and `/api/v1/agents/metrics?workspaceId=...`, guarded by `resolveWorkspaceAccess` + `assertPermission(..., "agent:read")`) computes real-time operational aggregates from PostgreSQL in `apps/api/src/routes/agents.ts`:

```json
{
  "metrics": {
    "agents": {
      "totalRuns": 0,
      "successfulRuns": 0,
      "failedRuns": 0,
      "cancelledRuns": 0,
      "budgetExhaustionCount": 0,
      "averageModelCalls": 0,
      "averageToolCalls": 0
    },
    "tools": {
      "executionCount": 0,
      "succeededCount": 0,
      "failedCount": 0,
      "timeoutCount": 0,
      "averageLatencyMs": 0,
      "approvalRejectionRate": 0
    },
    "mcp": {
      "totalServers": 0,
      "connectedServers": 0,
      "errorServers": 0
    },
    "security": {
      "integrityOrPolicyRejections": 0,
      "expiredApprovals": 0
    }
  }
}
```

---

## 3. Real-Time SSE Streaming & Reconnection

- **Endpoint:** `GET /api/v1/agents/runs/:id/events`
- **Headers:** `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`.
- **Replay & Ordering:** Supports `Last-Event-ID` header (or `?lastEventId=` query param) to stream persisted `agent_run_events` strictly with `sequence > afterSeq`, eliminating lost transitions when clients reconnect or reload during `WAITING_FOR_APPROVAL` or long tool executions.
- **Keep-Alive:** Emits `: keep-alive\n\n` every `15_000` ms while active, closes automatically once terminal run states (`COMPLETED`, `FAILED`, `CANCELLED`, `TIMED_OUT`, `BUDGET_EXCEEDED`) complete, and detaches listeners cleanly on client `close`.

---

## 4. Secret Redaction Guarantees

- `packages/observability` structured Pino logger redacts authorization headers, cookies, passwords, API keys, and master keys.
- `packages/tools/src/validation.ts` applies regex secret redaction on serialized tool outputs prior to storing `tool_executions.outputJson` or emitting SSE events.
- `apps/api/src/routes/mcp.ts` (`formatServerDto`) returns only credential `id`, `authType`, and redacted `keyMask` — never plaintext bearer tokens or custom headers.
