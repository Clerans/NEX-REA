# NEXVISION AI — Phase 5 Database Design

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**ORM / Database:** Prisma 7.10.1 + PostgreSQL 16 (`pgvector/pgvector:pg16`)  
**Migration Policy:** Strictly additive; zero destructive changes to Phase 1–4 tables or triggers.

---

## 1. Entity Groups Introduced in Phase 5

### MCP Infrastructure
1. **`mcp_servers`** (`McpServer`): Workspace-scoped server registry (`id`, `workspaceId`, `organizationId`, `name`, `description`, `transportType` [`STREAMABLE_HTTP | STDIO`], `endpointUrl`, `command`, `argsJson`, `envKeysJson`, `allowLocalhost`, `enabled`, `status` [`DISCONNECTED | CONNECTING | CONNECTED | ERROR`], `lastConnectedAt`, `lastError`, `createdById`).
2. **`mcp_server_credentials`** (`McpServerCredential`): Reuses Phase 1 `EnvelopeVault` (`kmsProvider`, `kmsKeyId`, `keyVersion`, `encryptedDek`, `dekIv`, `dekAuthTag`, `encryptedSecret`, `secretIv`, `secretAuthTag`, `keyMask`, `authType`, `expiresAt`). Never stores raw bearer tokens or OAuth client/refresh secrets.
3. **`mcp_connections`** (`McpConnection`): Session/audit log tracking protocol handshake metadata (`serverVersion`, `capabilitiesJson`, `connectedAt`, `disconnectedAt`, `status`, `error`).
4. **`mcp_tools`** (`McpToolRegistration`): Discovered tool catalog bound to an `McpServer` (`toolName`, `sanitizedSchemaJson`, `description`, `discoveredAt`, `lastSeenAt`, `isPresent`).

### Tool Registry & Policies
5. **`tool_definitions`** (`ToolDefinitionRecord`): Unified platform registry spanning built-in and MCP-discovered tools (`toolKey`, `source` [`BUILTIN | MCP`], `mcpServerId`, `name`, `description`, `version`, `category`, `riskLevel`, `executionMode`, `defaultPolicy`, `timeoutMs`, `enabled`, `inputSchemaJson`, `outputSchemaJson`).
6. **`workspace_tool_policies`** (`WorkspaceToolPolicy`): Per-workspace allow/deny/approval overrides (`workspaceId`, `toolId`, `policyOverride` [`AUTO | ASK | DENY`], `riskOverride`, `enabled`, `maxTimeoutMs`, `policyVersion`).
7. **`organization_tool_policies`** (`OrganizationToolPolicy`): Org-wide hard guardrails overriding all member workspaces (`organizationId`, `toolKeyPattern` or `toolId`, `effect` [`ALLOW | REQUIRE_APPROVAL | DENY`], `enforcedRiskLevel`, `policyVersion`).
8. **`tool_permissions`** (`ToolPermission`): Fine-grained user/project permission overrides within a workspace (`workspaceId`, `projectId`, `userId`, `toolId`, `effect`, `grantedById`).

### Tool Executions & Approvals
9. **`tool_approvals`** (`ToolApproval`): Cryptographically bound HITL requests (`workspaceId`, `agentRunId`, `toolExecutionId`, `requestedById`, `toolId`, `toolName`, `mcpServerId`, `riskLevel`, `argumentsJson`, `actionSummary`, `expectedImpact`, `requestHash`, `policyVersion`, `status` [`PENDING | APPROVED | REJECTED | EXPIRED | CANCELLED`], `expiresAt`, `decidedAt`).
10. **`approval_decisions`** (`ApprovalDecision`): Immutable decision ledger (`approvalId`, `decidedById`, `decision`, `reason`, `ipAddress`, `correlationId`, `createdAt`).
11. **`tool_executions`** (`ToolExecution`): Central lifecycle table (`workspaceId`, `organizationId`, `projectId`, `agentRunId`, `conversationId`, `requestedById`, `toolId`, `mcpServerId`, `approvalId`, `idempotencyKey`, `status` [`REQUESTED | VALIDATING | AWAITING_APPROVAL | AUTHORIZED | QUEUED | RUNNING | SUCCEEDED | FAILED | CANCELLED | TIMED_OUT | DENIED | EXPIRED`], `inputJson`, `outputJson`, `errorCode`, `errorMessage`, `durationMs`, `startedAt`, `completedAt`).
12. **`tool_execution_events`** (`ToolExecutionEvent`): Ordered lifecycle trace per tool execution.

### Bounded Agent Orchestration
13. **`agent_runs`** (`AgentRun`): Persistent orchestrator run record (`workspaceId`, `organizationId`, `projectId`, `conversationId`, `createdById`, `idempotencyKey`, `taskPrompt`, `status` [`CREATED | PLANNING | RUNNING | WAITING_FOR_APPROVAL | WAITING_FOR_TOOL | COMPLETED | FAILED | CANCELLED | TIMED_OUT | BUDGET_EXCEEDED`], `providerSlug`, `modelId`, `currentStep`, `finalResponse`, `errorCode`, `errorMessage`, `startedAt`, `completedAt`).
14. **`agent_steps`** (`AgentStep`): Immutable ordered plan/reasoning/tool/observation steps (`runId`, `stepIndex`, `stepType`, `status`, `modelCallsUsed`, `inputTokens`, `outputTokens`, `toolExecutionId`, `approvalId`, `payloadJson`, `durationMs`).
15. **`agent_execution_budgets`** (`AgentExecutionBudget`): Exact configured caps & consumed totals per run (`maxSteps`, `usedSteps`, `maxToolCalls`, `usedToolCalls`, `maxModelCalls`, `usedModelCalls`, `maxRuntimeMs`, `elapsedMs`, `maxInputTokens`, `usedInputTokens`, `maxOutputTokens`, `usedOutputTokens`, `maxCostPicoUsd` `BigInt`, `usedCostPicoUsd` `BigInt`, `maxToolOutputBytes`).
16. **`agent_run_events`** (`AgentRunEvent`): Ordered SSE replay ledger (`runId`, `sequence`, `eventType`, `payloadJson`, `createdAt`).

---

## 2. Key Indexes & Tenancy Constraints

- `mcp_servers`: `@@unique([workspaceId, name])`, `@@index([workspaceId, enabled])`.
- `tool_definitions`: `@@unique([workspaceId, toolKey])` for tenant-isolated MCP tools and nullable `workspaceId` unique partial/scoped key for global built-in definitions (`toolKey` globally scoped when `source = BUILTIN`).
- `tool_approvals`: `@@index([workspaceId, status, expiresAt])`, `@@index([agentRunId, status])`.
- `tool_executions`: `@@unique([workspaceId, idempotencyKey])`, `@@index([agentRunId, createdAt])`, `@@index([workspaceId, status])`.
- `agent_runs`: `@@unique([workspaceId, idempotencyKey])`, `@@index([workspaceId, status, updatedAt])`, `@@index([projectId, createdAt])`.
- `agent_run_events`: `@@unique([runId, sequence])` for deterministic `Last-Event-ID` SSE resumption.
