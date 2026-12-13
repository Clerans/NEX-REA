-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('SYSTEM', 'USER', 'ASSISTANT', 'TOOL');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('PENDING', 'STREAMING', 'COMPLETED', 'STOPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "GenerationStatus" AS ENUM ('QUEUED', 'STREAMING', 'COMPLETED', 'STOPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "RoutingMode" AS ENUM ('MANUAL', 'AUTO');

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "title" VARCHAR(240) NOT NULL,
    "system_prompt" TEXT,
    "active_branch_id" UUID,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_branches" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "head_message_id" UUID,
    "parent_branch_id" UUID,
    "fork_from_message_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversation_branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "branch_id" UUID,
    "parent_id" UUID,
    "sequence_number" INTEGER NOT NULL,
    "role" "MessageRole" NOT NULL,
    "status" "MessageStatus" NOT NULL DEFAULT 'COMPLETED',
    "content_blocks_json" JSONB NOT NULL,
    "text_content" TEXT NOT NULL,
    "provider_slug" VARCHAR(64),
    "model_id" VARCHAR(200),
    "finish_reason" VARCHAR(40),
    "is_edited" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "branch_id" UUID,
    "user_message_id" UUID NOT NULL,
    "assistant_message_id" UUID NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "status" "GenerationStatus" NOT NULL DEFAULT 'QUEUED',
    "provider_slug" VARCHAR(64),
    "model_id" VARCHAR(200),
    "credential_id" UUID,
    "finish_reason" VARCHAR(40),
    "error_code" VARCHAR(64),
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "generations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generation_events" (
    "id" UUID NOT NULL,
    "generation_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "generation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_preferences" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" UUID,
    "organization_id" UUID,
    "mode" "RoutingMode" NOT NULL DEFAULT 'MANUAL',
    "preferred_provider" VARCHAR(64),
    "preferred_model" VARCHAR(200),
    "strategy" VARCHAR(32) NOT NULL DEFAULT 'balanced',
    "fallback_policy_json" JSONB,
    "org_policy_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_usage_records" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "organization_id" UUID,
    "conversation_id" UUID NOT NULL,
    "generation_id" UUID NOT NULL,
    "provider_slug" VARCHAR(64) NOT NULL,
    "model_id" VARCHAR(200) NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "cached_tokens" INTEGER NOT NULL DEFAULT 0,
    "reasoning_tokens" INTEGER NOT NULL DEFAULT 0,
    "provider_cost_pico_usd" BIGINT,
    "estimated_cost_pico_usd" BIGINT NOT NULL,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "billing_metadata_json" JSONB,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_usage_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_analytics_daily" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "provider_slug" VARCHAR(64) NOT NULL,
    "model_id" VARCHAR(200) NOT NULL,
    "request_count" INTEGER NOT NULL DEFAULT 0,
    "total_input_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_output_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_cached_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_estimated_pico_usd" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "usage_analytics_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "conversations_workspace_id_updated_at_idx" ON "conversations"("workspace_id", "updated_at");

-- CreateIndex
CREATE INDEX "conversations_workspace_id_is_archived_idx" ON "conversations"("workspace_id", "is_archived");

-- CreateIndex
CREATE INDEX "conversations_created_by_id_idx" ON "conversations"("created_by_id");

-- CreateIndex
CREATE INDEX "conversation_branches_conversation_id_created_at_idx" ON "conversation_branches"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "conversation_branches_parent_branch_id_idx" ON "conversation_branches"("parent_branch_id");

-- CreateIndex
CREATE INDEX "messages_conversation_id_sequence_number_idx" ON "messages"("conversation_id", "sequence_number");

-- CreateIndex
CREATE INDEX "messages_conversation_id_parent_id_idx" ON "messages"("conversation_id", "parent_id");

-- CreateIndex
CREATE INDEX "messages_branch_id_sequence_number_idx" ON "messages"("branch_id", "sequence_number");

-- CreateIndex
CREATE INDEX "generations_conversation_id_created_at_idx" ON "generations"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "generations_status_idx" ON "generations"("status");

-- CreateIndex
CREATE UNIQUE INDEX "generations_workspace_id_idempotency_key_key" ON "generations"("workspace_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "generation_events_generation_id_created_at_idx" ON "generation_events"("generation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "generation_events_generation_id_sequence_key" ON "generation_events"("generation_id", "sequence");

-- CreateIndex
CREATE INDEX "model_preferences_organization_id_idx" ON "model_preferences"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "model_preferences_workspace_id_user_id_key" ON "model_preferences"("workspace_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_usage_records_generation_id_key" ON "billing_usage_records"("generation_id");

-- CreateIndex
CREATE INDEX "billing_usage_records_workspace_id_recorded_at_idx" ON "billing_usage_records"("workspace_id", "recorded_at");

-- CreateIndex
CREATE INDEX "billing_usage_records_organization_id_recorded_at_idx" ON "billing_usage_records"("organization_id", "recorded_at");

-- CreateIndex
CREATE INDEX "billing_usage_records_user_id_recorded_at_idx" ON "billing_usage_records"("user_id", "recorded_at");

-- CreateIndex
CREATE INDEX "billing_usage_records_provider_slug_model_id_recorded_at_idx" ON "billing_usage_records"("provider_slug", "model_id", "recorded_at");

-- CreateIndex
CREATE INDEX "usage_analytics_daily_workspace_id_day_idx" ON "usage_analytics_daily"("workspace_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "usage_analytics_daily_workspace_id_day_provider_slug_model__key" ON "usage_analytics_daily"("workspace_id", "day", "provider_slug", "model_id");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_branches" ADD CONSTRAINT "conversation_branches_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_branches" ADD CONSTRAINT "conversation_branches_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "conversation_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "conversation_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_user_message_id_fkey" FOREIGN KEY ("user_message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_assistant_message_id_fkey" FOREIGN KEY ("assistant_message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_events" ADD CONSTRAINT "generation_events_generation_id_fkey" FOREIGN KEY ("generation_id") REFERENCES "generations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_preferences" ADD CONSTRAINT "model_preferences_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_preferences" ADD CONSTRAINT "model_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_preferences" ADD CONSTRAINT "model_preferences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_analytics_daily" ADD CONSTRAINT "usage_analytics_daily_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Enforce single workspace-default model preference when user_id IS NULL
CREATE UNIQUE INDEX "model_preferences_workspace_default_uidx" ON "model_preferences"("workspace_id") WHERE "user_id" IS NULL;

-- Enforce append-only immutability (no UPDATEs) on billing_usage_records
CREATE OR REPLACE FUNCTION prevent_billing_usage_update()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'billing_usage_records rows are immutable and cannot be updated';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "billing_usage_records_immutable_update_trg"
BEFORE UPDATE ON "billing_usage_records"
FOR EACH ROW EXECUTE FUNCTION prevent_billing_usage_update();
