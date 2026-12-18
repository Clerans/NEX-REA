# NEXVISION AI — Phase 6 Database Design

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Migration Policy:** Strictly additive Prisma migration (`add_phase6_multiagent_workflows_schedules`), preserving all Phase 1–5 tables, constraints, and data.

---

## 1. Enum Extensions (Additive)

- `AgentRunStatus`: add `DELEGATING`, `WAITING_FOR_AGENT`, `REVIEWING`, `REPLANNING`, `PAUSED`.
- `MemoryType`: add `AGENT_PROFILE_MEMORY`, `TASK_SUMMARY`, `WORKFLOW_SUMMARY`, `RESEARCH_EVIDENCE`.
- New Phase 6 Enums:
  - `AgentProfileCategory`: `RESEARCH`, `ENGINEERING`, `ANALYSIS`, `DOCUMENTATION`, `BUSINESS`, `WORKFLOW`, `CUSTOM`
  - `AgentTaskStatus`: `PENDING`, `RUNNING`, `WAITING_FOR_APPROVAL`, `COMPLETED`, `FAILED`, `CANCELLED`
  - `BrowserSessionStatus`: `RUNNING`, `COMPLETED`, `FAILED`, `CANCELLED`, `TIMED_OUT`
  - `CodingTaskStatus`: `PENDING`, `ANALYZING`, `AWAITING_APPROVAL`, `APPROVED`, `REJECTED`, `COMPLETED`, `FAILED`, `CANCELLED`
  - `WorkflowStatus`: `DRAFT`, `PUBLISHED`, `ARCHIVED`
  - `WorkflowExecutionStatus`: `QUEUED`, `RUNNING`, `WAITING_FOR_APPROVAL`, `PAUSED`, `COMPLETED`, `FAILED`, `CANCELLED`, `TIMED_OUT`
  - `WorkflowNodeStatus`: `PENDING`, `RUNNING`, `WAITING_FOR_APPROVAL`, `SUCCEEDED`, `FAILED`, `SKIPPED`, `CANCELLED`
  - `ScheduleTriggerType`: `ONE_TIME`, `DAILY`, `WEEKLY`, `MONTHLY`, `CRON`
  - `ScheduleStatus`: `ACTIVE`, `PAUSED`, `DISABLED`
  - `ScheduleExecutionStatus`: `TRIGGERED`, `SUCCEEDED`, `FAILED`, `SKIPPED_DUPLICATE`, `DENIED_POLICY`

---

## 2. New Tables & Tenancy Indexes

### 2.1 Specialist Agent Profiles
- `agent_profiles`: `id`, `workspace_id`, `organization_id`, `slug`, `name`, `description`, `category`, `is_builtin`, `enabled`, `current_version`, `created_by_id`, `created_at`, `updated_at`. Unique `(workspace_id, slug)`.
- `agent_profile_versions`: `id`, `profile_id`, `version`, `system_instruction`, `default_provider`, `default_model`, `allowed_providers_json`, `allowed_tools_json`, `allowed_mcp_servers_json`, `risk_ceiling`, `max_steps`, `max_tool_calls`, `max_input_tokens`, `max_output_tokens`, `max_cost_pico_usd` (`BigInt`), `max_runtime_ms`, `context_config_json`, `created_by_id`, `created_at`. Unique `(profile_id, version)`.

### 2.2 Multi-Agent Orchestration & Long-Running Leases
- Extend `agent_runs` additively with nullable `parent_run_id` (self-FK), `profile_id` (FK `agent_profiles`), `depth` (`Int @default(0)`), `heartbeat_at`, `lease_expires_at`, `paused_at`.
- `agent_tasks`: `id`, `run_id` (FK `agent_runs`), `workspace_id`, `parent_task_id`, `assigned_profile_id`, `child_run_id`, `title`, `objective`, `status`, `depth`, `input_json`, `result_json`, `validation_status`, `error_message`, `started_at`, `completed_at`, `created_at`.
- `agent_task_dependencies`: `id`, `task_id`, `depends_on_task_id`. Unique `(task_id, depends_on_task_id)`.
- `agent_delegations`: `id`, `parent_run_id`, `child_run_id`, `task_id`, `from_profile_id`, `to_profile_id`, `depth`, `status`, `created_at`.
- `agent_collaboration_events`: `id`, `run_id`, `workspace_id`, `from_agent`, `to_agent`, `task_id`, `event_type`, `payload_json`, `validated`, `created_at`.

### 2.3 Browser Research
- `browser_sessions`: `id`, `workspace_id`, `project_id`, `agent_run_id`, `created_by_id`, `query`, `status`, `pages_visited`, `max_pages`, `final_report`, `error_message`, `started_at`, `completed_at`, `created_at`.
- `research_sources`: `id`, `session_id` (FK `browser_sessions`), `workspace_id`, `url`, `title`, `status_code`, `content_hash`, `retrieved_at`, `retrieval_status`, `error_message`.
- `research_evidence`: `id`, `session_id` (FK `browser_sessions`), `source_id` (FK `research_sources`), `workspace_id`, `excerpt`, `location_hint`, `created_at`.

### 2.4 Software Development Agent
- `repository_connections`: `id`, `workspace_id`, `project_id`, `name`, `local_path`, `remote_url`, `default_branch`, `enabled`, `created_by_id`, `created_at`, `updated_at`.
- `coding_workspaces`: `id`, `workspace_id`, `repository_id` (FK `repository_connections`), `created_by_id`, `task_prompt`, `branch_name`, `working_dir`, `status`, `summary`, `error_message`, `created_at`, `updated_at`, `completed_at`.
- `code_change_sets`: `id`, `coding_workspace_id` (FK `coding_workspaces`), `workspace_id`, `changed_files_json`, `diff_text`, `approval_id` (nullable FK `tool_approvals`), `status`, `created_at`, `applied_at`.
- `code_execution_records`: `id`, `coding_workspace_id` (FK `coding_workspaces`), `workspace_id`, `command`, `args_json`, `exit_code`, `stdout`, `stderr`, `duration_ms`, `created_at`.

### 2.5 Visual Workflow Automation
- `workflows`: `id`, `workspace_id`, `organization_id`, `project_id`, `name`, `description`, `status`, `current_version`, `created_by_id`, `created_at`, `updated_at`.
- `workflow_versions`: `id`, `workflow_id` (FK `workflows`), `version`, `nodes_json`, `edges_json`, `input_schema_json`, `output_schema_json`, `execution_policy_json`, `published_at`, `created_by_id`, `created_at`. Unique `(workflow_id, version)`.
- `workflow_nodes`: `id`, `workflow_version_id` (FK `workflow_versions`), `node_key`, `node_type`, `label`, `config_json`, `position_json`. Unique `(workflow_version_id, node_key)`.
- `workflow_executions`: `id`, `workflow_id` (FK `workflows`), `workflow_version_id` (FK `workflow_versions`), `workspace_id`, `created_by_id`, `idempotency_key`, `status`, `input_json`, `output_json`, `error_message`, `started_at`, `completed_at`, `created_at`. Unique `(workspace_id, idempotency_key)`.
- `workflow_node_executions`: `id`, `execution_id` (FK `workflow_executions`), `node_key`, `node_type`, `status`, `attempt`, `input_json`, `output_json`, `approval_id`, `error_message`, `started_at`, `completed_at`.

### 2.6 Scheduled & Recurring Automation
- `automation_schedules`: `id`, `workspace_id`, `organization_id`, `created_by_id`, `name`, `target_type` (`AGENT_RUN` | `WORKFLOW`), `workflow_id`, `agent_profile_id`, `task_prompt`, `trigger_type`, `cron_expression`, `timezone`, `status`, `max_retries`, `max_cost_pico_usd` (`BigInt`), `next_run_at`, `last_run_at`, `created_at`, `updated_at`.
- `schedule_executions`: `id`, `schedule_id` (FK `automation_schedules`), `workspace_id`, `slot_key`, `status`, `agent_run_id`, `workflow_execution_id`, `error_message`, `triggered_at`, `completed_at`. Unique `(schedule_id, slot_key)`.
