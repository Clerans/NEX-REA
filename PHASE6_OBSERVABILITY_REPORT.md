# PHASE 6 OBSERVABILITY REPORT — NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-18  

---

## 1. Structured Logging & Correlation

All Phase 6 API routes (`agentProfiles`, `agentRuns`, `research`, `coding`, `workflows`, `schedules`) and background worker ticks (`tickDueSchedules`, `recoverStaleRuns`) use `@nexvision/observability` Pino structured logging with:
- Request correlation IDs (`req.correlationId`) propagated from Express middleware.
- Automatic secret redaction for authorization headers, cookies, and provider keys.
- Normalized `AppError` payloads with HTTP status codes and retryability flags.

## 2. Tracked Phase 6 Telemetry & Persistence

### 2.1 Multi-Agent & Long-Running Execution
- **Run & Subtask States**: `AgentRun` (`status`, `depth`, `parentRunId`, `leaseOwner`, `leaseExpiresAt`, `pausedAt`) and `AgentTask` (`specialistSlug`, `status`, `depth`, `resultSummary`).
- **Collaboration Events**: `AgentCollaborationEvent` records `DELEGATED`, `COMPLETED`, `FAILED`, and `CANCELLED` transitions between supervisor and specialists.
- **Shared Budgets**: `AgentBudget` tracks `usedSteps`, `usedToolCalls`, `usedModelCalls`, `usedInputTokens`, `usedOutputTokens`, and `usedCostPicoUsd` (BigInt fixed-precision).

### 2.2 Browser Research
- `BrowserSession` tracks `status`, `maxPages`, `pagesVisited`, `errorMessage`, `createdAt`, and `completedAt`.
- `ResearchSource` and `ResearchEvidence` persist retrieved URLs, titles, status, excerpts, and timestamps.

### 2.3 Coding Agent
- `CodingWorkspace` tracks repository, branch, status, and summary.
- `CodeExecutionRecord` persists each allowlisted command, exit code, `stdoutExcerpt`, `stderrExcerpt`, and `durationMs`.
- `CodeChangeSet` tracks `changedFilesJson`, `diffText`, `approvalId`, and `status` (`PENDING_APPROVAL` → `APPLIED`).

### 2.4 Workflows & Schedules
- `WorkflowExecution` and `WorkflowNodeExecution` persist per-node `status`, `outputJson`, `errorMessage`, and completion timestamps.
- `AutomationSchedule` and `ScheduleExecution` persist `slotKey`, `status` (`TRIGGERED` / `FAILED`), `workflowExecutionId`, and `errorMessage`.

### 2.5 Audit Logs
Security-critical actions (`agent_profile.created`, `agent_run.started`, `agent_run.cancelled`, `coding.patch_approved`, `workflow.published`, `schedule.triggered`) are recorded in `AuditLog` with `workspaceId`, `actorUserId`, `action`, `resourceType`, and `resourceId`.
