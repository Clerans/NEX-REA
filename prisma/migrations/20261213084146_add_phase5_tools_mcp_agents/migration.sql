-- CreateEnum
CREATE TYPE "McpTransportType" AS ENUM ('STREAMABLE_HTTP', 'STDIO');

-- CreateEnum
CREATE TYPE "McpServerStatus" AS ENUM ('DISCONNECTED', 'CONNECTING', 'CONNECTED', 'ERROR');

-- CreateEnum
CREATE TYPE "ToolSource" AS ENUM ('BUILTIN', 'MCP');

-- CreateEnum
CREATE TYPE "ToolRiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "ToolExecutionMode" AS ENUM ('SYNC', 'WORKER', 'MCP');

-- CreateEnum
CREATE TYPE "ToolPermissionPolicy" AS ENUM ('AUTO', 'ASK', 'DENY');

-- CreateEnum
CREATE TYPE "ToolPolicyEffect" AS ENUM ('ALLOW', 'REQUIRE_APPROVAL', 'DENY');

-- CreateEnum
CREATE TYPE "ToolExecutionStatus" AS ENUM ('REQUESTED', 'VALIDATING', 'AWAITING_APPROVAL', 'AUTHORIZED', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'DENIED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ToolApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AgentRunStatus" AS ENUM ('CREATED', 'PLANNING', 'RUNNING', 'WAITING_FOR_APPROVAL', 'WAITING_FOR_TOOL', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'BUDGET_EXCEEDED');

-- CreateTable
CREATE TABLE "mcp_servers" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "transport_type" "McpTransportType" NOT NULL,
    "endpoint_url" VARCHAR(1024),
    "command" VARCHAR(512),
    "args_json" JSONB,
    "env_keys_json" JSONB,
    "allow_localhost" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" "McpServerStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "last_error" TEXT,
    "last_connected_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_servers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_server_credentials" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "auth_type" VARCHAR(40) NOT NULL DEFAULT 'BEARER',
    "kms_provider" VARCHAR(64) NOT NULL,
    "kms_key_id" VARCHAR(256) NOT NULL,
    "key_version" INTEGER NOT NULL,
    "encrypted_dek" TEXT NOT NULL,
    "dek_iv" VARCHAR(64) NOT NULL,
    "dek_auth_tag" VARCHAR(64) NOT NULL,
    "encrypted_secret" TEXT NOT NULL,
    "secret_iv" VARCHAR(64) NOT NULL,
    "secret_auth_tag" VARCHAR(64) NOT NULL,
    "key_mask" VARCHAR(32) NOT NULL,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_server_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_connections" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "status" "McpServerStatus" NOT NULL,
    "server_name" VARCHAR(160),
    "server_version" VARCHAR(64),
    "capabilities_json" JSONB,
    "error" TEXT,
    "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnected_at" TIMESTAMP(3),

    CONSTRAINT "mcp_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_tools" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "external_name" VARCHAR(160) NOT NULL,
    "normalized_tool_key" VARCHAR(220) NOT NULL,
    "description" TEXT NOT NULL,
    "input_schema_json" JSONB NOT NULL,
    "output_schema_json" JSONB,
    "annotations_json" JSONB,
    "assigned_risk_level" "ToolRiskLevel" NOT NULL,
    "is_present" BOOLEAN NOT NULL DEFAULT true,
    "discovered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_tools_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_definitions" (
    "id" UUID NOT NULL,
    "tool_key" VARCHAR(220) NOT NULL,
    "workspace_id" UUID,
    "mcp_server_id" UUID,
    "source" "ToolSource" NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT NOT NULL,
    "version" VARCHAR(32) NOT NULL,
    "category" VARCHAR(64) NOT NULL,
    "risk_level" "ToolRiskLevel" NOT NULL,
    "execution_mode" "ToolExecutionMode" NOT NULL,
    "default_policy" "ToolPermissionPolicy" NOT NULL,
    "timeout_ms" INTEGER NOT NULL DEFAULT 15000,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "input_schema_json" JSONB NOT NULL,
    "output_schema_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_tool_policies" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "tool_key" VARCHAR(220) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "policy_override" "ToolPermissionPolicy" NOT NULL DEFAULT 'ASK',
    "risk_override" "ToolRiskLevel",
    "max_timeout_ms" INTEGER,
    "policy_version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workspace_tool_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_tool_policies" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "tool_key_pattern" VARCHAR(220) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "effect" "ToolPolicyEffect" NOT NULL DEFAULT 'REQUIRE_APPROVAL',
    "min_risk_level" "ToolRiskLevel",
    "policy_version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_tool_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_permissions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID,
    "user_id" UUID NOT NULL,
    "tool_key" VARCHAR(220) NOT NULL,
    "effect" VARCHAR(24) NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tool_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_runs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "project_id" UUID,
    "conversation_id" UUID,
    "created_by_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "task_prompt" TEXT NOT NULL,
    "status" "AgentRunStatus" NOT NULL DEFAULT 'CREATED',
    "provider_slug" VARCHAR(64),
    "model_id" VARCHAR(200),
    "current_step" INTEGER NOT NULL DEFAULT 0,
    "final_response" TEXT,
    "state_snapshot_json" JSONB,
    "error_code" VARCHAR(64),
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_execution_budgets" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "max_steps" INTEGER NOT NULL,
    "used_steps" INTEGER NOT NULL DEFAULT 0,
    "max_tool_calls" INTEGER NOT NULL,
    "used_tool_calls" INTEGER NOT NULL DEFAULT 0,
    "max_model_calls" INTEGER NOT NULL,
    "used_model_calls" INTEGER NOT NULL DEFAULT 0,
    "max_runtime_ms" INTEGER NOT NULL,
    "max_tool_runtime_ms" INTEGER NOT NULL,
    "max_input_tokens" INTEGER NOT NULL,
    "used_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "max_output_tokens" INTEGER NOT NULL,
    "used_output_tokens" INTEGER NOT NULL DEFAULT 0,
    "max_cost_pico_usd" BIGINT NOT NULL,
    "used_cost_pico_usd" BIGINT NOT NULL DEFAULT 0,
    "max_tool_output_bytes" INTEGER NOT NULL,
    "max_context_tokens" INTEGER NOT NULL,
    "max_concurrent_runs" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_execution_budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_steps" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "step_index" INTEGER NOT NULL,
    "step_type" VARCHAR(64) NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "model_calls_used" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "tool_execution_id" UUID,
    "approval_id" UUID,
    "payload_json" JSONB NOT NULL,
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_run_events" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_run_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_executions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "project_id" UUID,
    "agent_run_id" UUID,
    "conversation_id" UUID,
    "requested_by_id" UUID NOT NULL,
    "tool_key" VARCHAR(220) NOT NULL,
    "mcp_server_id" UUID,
    "approval_id" UUID,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "status" "ToolExecutionStatus" NOT NULL DEFAULT 'REQUESTED',
    "input_json" JSONB NOT NULL,
    "output_json" JSONB,
    "error_code" VARCHAR(64),
    "errorMessage" TEXT,
    "duration_ms" INTEGER,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_execution_events" (
    "id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tool_execution_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_approvals" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "agent_run_id" UUID,
    "tool_execution_id" UUID NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "tool_key" VARCHAR(220) NOT NULL,
    "tool_name" VARCHAR(160) NOT NULL,
    "mcp_server_id" UUID,
    "risk_level" "ToolRiskLevel" NOT NULL,
    "arguments_json" JSONB NOT NULL,
    "action_summary" VARCHAR(400) NOT NULL,
    "expected_impact" VARCHAR(500) NOT NULL,
    "request_hash" VARCHAR(128) NOT NULL,
    "policy_version" INTEGER NOT NULL,
    "status" "ToolApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_decisions" (
    "id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "decided_by_id" UUID NOT NULL,
    "decision" VARCHAR(24) NOT NULL,
    "reason" VARCHAR(400),
    "ip_address" VARCHAR(64),
    "correlation_id" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcp_servers_workspace_id_enabled_status_idx" ON "mcp_servers"("workspace_id", "enabled", "status");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_servers_workspace_id_name_key" ON "mcp_servers"("workspace_id", "name");

-- CreateIndex
CREATE INDEX "mcp_server_credentials_workspace_id_idx" ON "mcp_server_credentials"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_server_credentials_server_id_auth_type_key" ON "mcp_server_credentials"("server_id", "auth_type");

-- CreateIndex
CREATE INDEX "mcp_connections_server_id_connected_at_idx" ON "mcp_connections"("server_id", "connected_at");

-- CreateIndex
CREATE INDEX "mcp_tools_workspace_id_is_present_idx" ON "mcp_tools"("workspace_id", "is_present");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_tools_server_id_external_name_key" ON "mcp_tools"("server_id", "external_name");

-- CreateIndex
CREATE UNIQUE INDEX "tool_definitions_tool_key_key" ON "tool_definitions"("tool_key");

-- CreateIndex
CREATE INDEX "tool_definitions_workspace_id_enabled_idx" ON "tool_definitions"("workspace_id", "enabled");

-- CreateIndex
CREATE INDEX "tool_definitions_mcp_server_id_idx" ON "tool_definitions"("mcp_server_id");

-- CreateIndex
CREATE INDEX "workspace_tool_policies_workspace_id_idx" ON "workspace_tool_policies"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_tool_policies_workspace_id_tool_key_key" ON "workspace_tool_policies"("workspace_id", "tool_key");

-- CreateIndex
CREATE INDEX "organization_tool_policies_organization_id_idx" ON "organization_tool_policies"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_tool_policies_organization_id_tool_key_pattern_key" ON "organization_tool_policies"("organization_id", "tool_key_pattern");

-- CreateIndex
CREATE INDEX "tool_permissions_workspace_id_user_id_idx" ON "tool_permissions"("workspace_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tool_permissions_workspace_id_project_id_user_id_tool_key_key" ON "tool_permissions"("workspace_id", "project_id", "user_id", "tool_key");

-- CreateIndex
CREATE INDEX "agent_runs_workspace_id_status_updated_at_idx" ON "agent_runs"("workspace_id", "status", "updated_at");

-- CreateIndex
CREATE INDEX "agent_runs_project_id_created_at_idx" ON "agent_runs"("project_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_runs_workspace_id_idempotency_key_key" ON "agent_runs"("workspace_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "agent_execution_budgets_run_id_key" ON "agent_execution_budgets"("run_id");

-- CreateIndex
CREATE INDEX "agent_steps_run_id_step_index_idx" ON "agent_steps"("run_id", "step_index");

-- CreateIndex
CREATE INDEX "agent_run_events_run_id_created_at_idx" ON "agent_run_events"("run_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_run_events_run_id_sequence_key" ON "agent_run_events"("run_id", "sequence");

-- CreateIndex
CREATE INDEX "tool_executions_agent_run_id_created_at_idx" ON "tool_executions"("agent_run_id", "created_at");

-- CreateIndex
CREATE INDEX "tool_executions_workspace_id_status_idx" ON "tool_executions"("workspace_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "tool_executions_workspace_id_idempotency_key_key" ON "tool_executions"("workspace_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "tool_execution_events_execution_id_created_at_idx" ON "tool_execution_events"("execution_id", "created_at");

-- CreateIndex
CREATE INDEX "tool_approvals_workspace_id_status_expires_at_idx" ON "tool_approvals"("workspace_id", "status", "expires_at");

-- CreateIndex
CREATE INDEX "tool_approvals_agent_run_id_status_idx" ON "tool_approvals"("agent_run_id", "status");

-- CreateIndex
CREATE INDEX "approval_decisions_approval_id_created_at_idx" ON "approval_decisions"("approval_id", "created_at");

-- AddForeignKey
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_server_credentials" ADD CONSTRAINT "mcp_server_credentials_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_tools" ADD CONSTRAINT "mcp_tools_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_tool_policies" ADD CONSTRAINT "workspace_tool_policies_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_tool_policies" ADD CONSTRAINT "organization_tool_policies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_permissions" ADD CONSTRAINT "tool_permissions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_permissions" ADD CONSTRAINT "tool_permissions_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_execution_budgets" ADD CONSTRAINT "agent_execution_budgets_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_run_events" ADD CONSTRAINT "agent_run_events_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_executions" ADD CONSTRAINT "tool_executions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_executions" ADD CONSTRAINT "tool_executions_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_executions" ADD CONSTRAINT "tool_executions_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_execution_events" ADD CONSTRAINT "tool_execution_events_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "tool_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "tool_approvals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
