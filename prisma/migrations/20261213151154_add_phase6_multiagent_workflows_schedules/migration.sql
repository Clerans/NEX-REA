-- CreateEnum
CREATE TYPE "AgentProfileCategory" AS ENUM ('RESEARCH', 'ENGINEERING', 'ANALYSIS', 'DOCUMENTATION', 'BUSINESS', 'WORKFLOW', 'CUSTOM');

-- CreateEnum
CREATE TYPE "AgentTaskStatus" AS ENUM ('PENDING', 'RUNNING', 'WAITING_FOR_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BrowserSessionStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "CodingTaskStatus" AS ENUM ('PENDING', 'ANALYZING', 'AWAITING_APPROVAL', 'APPROVED', 'REJECTED', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WorkflowStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "WorkflowExecutionStatus" AS ENUM ('QUEUED', 'RUNNING', 'WAITING_FOR_APPROVAL', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "WorkflowNodeStatus" AS ENUM ('PENDING', 'RUNNING', 'WAITING_FOR_APPROVAL', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ScheduleTriggerType" AS ENUM ('ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'CRON');

-- CreateEnum
CREATE TYPE "ScheduleStatus" AS ENUM ('ACTIVE', 'PAUSED', 'DISABLED');

-- CreateEnum
CREATE TYPE "ScheduleExecutionStatus" AS ENUM ('TRIGGERED', 'SUCCEEDED', 'FAILED', 'SKIPPED_DUPLICATE', 'DENIED_POLICY');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AgentRunStatus" ADD VALUE 'DELEGATING';
ALTER TYPE "AgentRunStatus" ADD VALUE 'WAITING_FOR_AGENT';
ALTER TYPE "AgentRunStatus" ADD VALUE 'REVIEWING';
ALTER TYPE "AgentRunStatus" ADD VALUE 'REPLANNING';
ALTER TYPE "AgentRunStatus" ADD VALUE 'PAUSED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "MemoryType" ADD VALUE 'AGENT_PROFILE_MEMORY';
ALTER TYPE "MemoryType" ADD VALUE 'TASK_SUMMARY';
ALTER TYPE "MemoryType" ADD VALUE 'WORKFLOW_SUMMARY';
ALTER TYPE "MemoryType" ADD VALUE 'RESEARCH_EVIDENCE';

-- AlterTable
ALTER TABLE "agent_runs" ADD COLUMN     "depth" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "heartbeat_at" TIMESTAMP(3),
ADD COLUMN     "lease_expires_at" TIMESTAMP(3),
ADD COLUMN     "parent_run_id" UUID,
ADD COLUMN     "paused_at" TIMESTAMP(3),
ADD COLUMN     "profile_id" UUID;

-- CreateTable
CREATE TABLE "agent_profiles" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "slug" VARCHAR(120) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "category" "AgentProfileCategory" NOT NULL DEFAULT 'CUSTOM',
    "is_builtin" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_profile_versions" (
    "id" UUID NOT NULL,
    "profile_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "system_instruction" TEXT NOT NULL,
    "default_provider" VARCHAR(64),
    "default_model" VARCHAR(200),
    "allowed_providers_json" JSONB NOT NULL,
    "allowed_tools_json" JSONB NOT NULL,
    "allowed_mcp_servers_json" JSONB NOT NULL,
    "risk_ceiling" "ToolRiskLevel" NOT NULL DEFAULT 'MEDIUM',
    "max_steps" INTEGER NOT NULL DEFAULT 8,
    "max_tool_calls" INTEGER NOT NULL DEFAULT 12,
    "max_input_tokens" INTEGER NOT NULL DEFAULT 90000,
    "max_output_tokens" INTEGER NOT NULL DEFAULT 16000,
    "max_cost_pico_usd" BIGINT NOT NULL DEFAULT 350000000000,
    "max_runtime_ms" INTEGER NOT NULL DEFAULT 120000,
    "context_config_json" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_profile_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tasks" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "parent_task_id" UUID,
    "assigned_profile_id" UUID,
    "profile_slug" VARCHAR(120),
    "child_run_id" UUID,
    "title" VARCHAR(200) NOT NULL,
    "objective" TEXT NOT NULL,
    "status" "AgentTaskStatus" NOT NULL DEFAULT 'PENDING',
    "depth" INTEGER NOT NULL DEFAULT 1,
    "input_json" JSONB,
    "result_json" JSONB,
    "validation_status" VARCHAR(40),
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_task_dependencies" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "depends_on_task_id" UUID NOT NULL,

    CONSTRAINT "agent_task_dependencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_delegations" (
    "id" UUID NOT NULL,
    "parent_run_id" UUID NOT NULL,
    "child_run_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "from_profile_id" UUID,
    "to_profile_id" UUID,
    "depth" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(40) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_delegations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_collaboration_events" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "from_agent" VARCHAR(120) NOT NULL,
    "to_agent" VARCHAR(120) NOT NULL,
    "task_id" UUID,
    "event_type" VARCHAR(64) NOT NULL,
    "payload_json" JSONB NOT NULL,
    "validated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_collaboration_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "browser_sessions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID,
    "agent_run_id" UUID,
    "created_by_id" UUID NOT NULL,
    "query" VARCHAR(1000) NOT NULL,
    "status" "BrowserSessionStatus" NOT NULL DEFAULT 'RUNNING',
    "pages_visited" INTEGER NOT NULL DEFAULT 0,
    "max_pages" INTEGER NOT NULL DEFAULT 5,
    "final_report" TEXT,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "browser_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_sources" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "status_code" INTEGER NOT NULL DEFAULT 0,
    "content_hash" VARCHAR(128) NOT NULL,
    "retrieval_status" VARCHAR(32) NOT NULL,
    "error_message" TEXT,
    "retrieved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "research_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_evidence" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "excerpt" TEXT NOT NULL,
    "location_hint" VARCHAR(200),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "research_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repository_connections" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID,
    "name" VARCHAR(160) NOT NULL,
    "local_path" VARCHAR(1024) NOT NULL,
    "remote_url" VARCHAR(1024),
    "default_branch" VARCHAR(120) NOT NULL DEFAULT 'main',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "repository_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coding_workspaces" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "task_prompt" TEXT NOT NULL,
    "branch_name" VARCHAR(160) NOT NULL,
    "working_dir" VARCHAR(1024) NOT NULL,
    "status" "CodingTaskStatus" NOT NULL DEFAULT 'PENDING',
    "summary" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "coding_workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "code_change_sets" (
    "id" UUID NOT NULL,
    "coding_workspace_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "changed_files_json" JSONB NOT NULL,
    "patches_json" JSONB NOT NULL,
    "diff_text" TEXT NOT NULL,
    "approval_id" UUID,
    "status" VARCHAR(40) NOT NULL DEFAULT 'PENDING_APPROVAL',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "applied_at" TIMESTAMP(3),

    CONSTRAINT "code_change_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "code_execution_records" (
    "id" UUID NOT NULL,
    "coding_workspace_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "command" VARCHAR(120) NOT NULL,
    "args_json" JSONB NOT NULL,
    "exit_code" INTEGER NOT NULL,
    "stdout" TEXT NOT NULL,
    "stderr" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_execution_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflows" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "project_id" UUID,
    "name" VARCHAR(160) NOT NULL,
    "description" VARCHAR(500) NOT NULL DEFAULT '',
    "status" "WorkflowStatus" NOT NULL DEFAULT 'DRAFT',
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_versions" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "nodes_json" JSONB NOT NULL,
    "edges_json" JSONB NOT NULL,
    "input_schema_json" JSONB,
    "output_schema_json" JSONB,
    "execution_policy_json" JSONB,
    "published_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_nodes" (
    "id" UUID NOT NULL,
    "workflow_version_id" UUID NOT NULL,
    "node_key" VARCHAR(120) NOT NULL,
    "node_type" VARCHAR(64) NOT NULL,
    "label" VARCHAR(160) NOT NULL,
    "config_json" JSONB NOT NULL,
    "position_json" JSONB NOT NULL,

    CONSTRAINT "workflow_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_executions" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "workflow_version_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "status" "WorkflowExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "input_json" JSONB NOT NULL,
    "output_json" JSONB,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_node_executions" (
    "id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "node_key" VARCHAR(120) NOT NULL,
    "node_type" VARCHAR(64) NOT NULL,
    "status" "WorkflowNodeStatus" NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "input_json" JSONB,
    "output_json" JSONB,
    "approval_id" UUID,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "workflow_node_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_schedules" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "created_by_id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "target_type" VARCHAR(32) NOT NULL,
    "workflow_id" UUID,
    "agent_profile_id" UUID,
    "task_prompt" TEXT,
    "trigger_type" "ScheduleTriggerType" NOT NULL,
    "cron_expression" VARCHAR(120),
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "status" "ScheduleStatus" NOT NULL DEFAULT 'ACTIVE',
    "max_retries" INTEGER NOT NULL DEFAULT 2,
    "max_cost_pico_usd" BIGINT NOT NULL DEFAULT 250000000000,
    "next_run_at" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_executions" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "slot_key" VARCHAR(180) NOT NULL,
    "status" "ScheduleExecutionStatus" NOT NULL DEFAULT 'TRIGGERED',
    "agent_run_id" UUID,
    "workflow_execution_id" UUID,
    "error_message" TEXT,
    "triggered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "schedule_executions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_profiles_workspace_id_enabled_idx" ON "agent_profiles"("workspace_id", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "agent_profiles_workspace_id_slug_key" ON "agent_profiles"("workspace_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "agent_profile_versions_profile_id_version_key" ON "agent_profile_versions"("profile_id", "version");

-- CreateIndex
CREATE INDEX "agent_tasks_run_id_status_idx" ON "agent_tasks"("run_id", "status");

-- CreateIndex
CREATE INDEX "agent_tasks_workspace_id_created_at_idx" ON "agent_tasks"("workspace_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_task_dependencies_task_id_depends_on_task_id_key" ON "agent_task_dependencies"("task_id", "depends_on_task_id");

-- CreateIndex
CREATE INDEX "agent_delegations_parent_run_id_idx" ON "agent_delegations"("parent_run_id");

-- CreateIndex
CREATE INDEX "agent_delegations_child_run_id_idx" ON "agent_delegations"("child_run_id");

-- CreateIndex
CREATE INDEX "agent_collaboration_events_run_id_created_at_idx" ON "agent_collaboration_events"("run_id", "created_at");

-- CreateIndex
CREATE INDEX "browser_sessions_workspace_id_created_at_idx" ON "browser_sessions"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "research_sources_session_id_idx" ON "research_sources"("session_id");

-- CreateIndex
CREATE INDEX "research_evidence_session_id_idx" ON "research_evidence"("session_id");

-- CreateIndex
CREATE INDEX "repository_connections_workspace_id_idx" ON "repository_connections"("workspace_id");

-- CreateIndex
CREATE INDEX "coding_workspaces_workspace_id_created_at_idx" ON "coding_workspaces"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "code_change_sets_coding_workspace_id_idx" ON "code_change_sets"("coding_workspace_id");

-- CreateIndex
CREATE INDEX "code_execution_records_coding_workspace_id_created_at_idx" ON "code_execution_records"("coding_workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "workflows_workspace_id_updated_at_idx" ON "workflows"("workspace_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_versions_workflow_id_version_key" ON "workflow_versions"("workflow_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_nodes_workflow_version_id_node_key_key" ON "workflow_nodes"("workflow_version_id", "node_key");

-- CreateIndex
CREATE INDEX "workflow_executions_workflow_id_created_at_idx" ON "workflow_executions"("workflow_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_executions_workspace_id_idempotency_key_key" ON "workflow_executions"("workspace_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "workflow_node_executions_execution_id_node_key_idx" ON "workflow_node_executions"("execution_id", "node_key");

-- CreateIndex
CREATE INDEX "automation_schedules_workspace_id_status_idx" ON "automation_schedules"("workspace_id", "status");

-- CreateIndex
CREATE INDEX "automation_schedules_status_next_run_at_idx" ON "automation_schedules"("status", "next_run_at");

-- CreateIndex
CREATE INDEX "schedule_executions_workspace_id_triggered_at_idx" ON "schedule_executions"("workspace_id", "triggered_at");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_executions_schedule_id_slot_key_key" ON "schedule_executions"("schedule_id", "slot_key");

-- CreateIndex
CREATE INDEX "agent_runs_parent_run_id_idx" ON "agent_runs"("parent_run_id");

-- AddForeignKey
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_parent_run_id_fkey" FOREIGN KEY ("parent_run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_profile_versions" ADD CONSTRAINT "agent_profile_versions_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "agent_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_task_dependencies" ADD CONSTRAINT "agent_task_dependencies_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "agent_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_collaboration_events" ADD CONSTRAINT "agent_collaboration_events_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_sources" ADD CONSTRAINT "research_sources_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "browser_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_evidence" ADD CONSTRAINT "research_evidence_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "browser_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_evidence" ADD CONSTRAINT "research_evidence_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "research_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coding_workspaces" ADD CONSTRAINT "coding_workspaces_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coding_workspaces" ADD CONSTRAINT "coding_workspaces_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repository_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_change_sets" ADD CONSTRAINT "code_change_sets_coding_workspace_id_fkey" FOREIGN KEY ("coding_workspace_id") REFERENCES "coding_workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_execution_records" ADD CONSTRAINT "code_execution_records_coding_workspace_id_fkey" FOREIGN KEY ("coding_workspace_id") REFERENCES "coding_workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_nodes" ADD CONSTRAINT "workflow_nodes_workflow_version_id_fkey" FOREIGN KEY ("workflow_version_id") REFERENCES "workflow_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workflow_version_id_fkey" FOREIGN KEY ("workflow_version_id") REFERENCES "workflow_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_node_executions" ADD CONSTRAINT "workflow_node_executions_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "workflow_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_schedules" ADD CONSTRAINT "automation_schedules_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_executions" ADD CONSTRAINT "schedule_executions_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "automation_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
