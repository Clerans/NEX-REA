-- CreateEnum
CREATE TYPE "UsageResourceType" AS ENUM ('AI_TOKENS', 'AI_REQUEST', 'TOOL_EXECUTION', 'AGENT_EXECUTION', 'BROWSER_RESEARCH', 'WORKFLOW_EXECUTION', 'DOCUMENT_STORAGE', 'FILE_UPLOAD', 'DOCUMENT_PROCESSING', 'OTHER');

-- CreateEnum
CREATE TYPE "UsageUnit" AS ENUM ('TOKEN', 'REQUEST', 'EXECUTION', 'BYTE', 'SECOND', 'JOB', 'UNIT');

-- CreateEnum
CREATE TYPE "UsageActorType" AS ENUM ('USER', 'AGENT', 'WORKFLOW', 'SCHEDULE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "UsageReservationStatus" AS ENUM ('RESERVED', 'COMMITTED', 'RELEASED', 'EXPIRED');

-- CreateTable
CREATE TABLE "usage_pricing_versions" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "model" VARCHAR(160) NOT NULL,
    "pricing_version" VARCHAR(64) NOT NULL,
    "input_per_1m_tokens_micros" BIGINT NOT NULL,
    "output_per_1m_tokens_micros" BIGINT NOT NULL,
    "cached_per_1m_tokens_micros" BIGINT NOT NULL,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source_ref" VARCHAR(160) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_pricing_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "workspace_id" UUID,
    "user_id" UUID,
    "actor_type" "UsageActorType" NOT NULL,
    "actor_id" VARCHAR(160),
    "root_execution_id" VARCHAR(160),
    "parent_execution_id" VARCHAR(160),
    "operation_id" VARCHAR(160) NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "resource_type" "UsageResourceType" NOT NULL,
    "operation" VARCHAR(120) NOT NULL,
    "provider" VARCHAR(64),
    "model" VARCHAR(160),
    "pricing_version" VARCHAR(64),
    "quantity" BIGINT NOT NULL,
    "unit" "UsageUnit" NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached_tokens" INTEGER NOT NULL DEFAULT 0,
    "estimated_cost_pico_usd" BIGINT NOT NULL DEFAULT 0,
    "actual_cost_pico_usd" BIGINT,
    "estimated_cost_minor" BIGINT NOT NULL DEFAULT 0,
    "actual_cost_minor" BIGINT,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "is_billable" BOOLEAN NOT NULL DEFAULT true,
    "billing_period_start" TIMESTAMP(3) NOT NULL,
    "billing_period_end" TIMESTAMP(3) NOT NULL,
    "metadata_json" JSONB,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_reservations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "workspace_id" UUID,
    "user_id" UUID,
    "resource_type" "UsageResourceType" NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "reserved_quantity" BIGINT NOT NULL,
    "committed_quantity" BIGINT,
    "unit" "UsageUnit" NOT NULL,
    "status" "UsageReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "billing_period_start" TIMESTAMP(3) NOT NULL,
    "billing_period_end" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "committed_at" TIMESTAMP(3),
    "released_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_adjustments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "reference_event_id" UUID,
    "resource_type" "UsageResourceType" NOT NULL,
    "quantity_delta" BIGINT NOT NULL,
    "cost_delta_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "reason" VARCHAR(300) NOT NULL,
    "created_by_id" UUID,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_aggregate_daily" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "workspace_id" VARCHAR(64) NOT NULL,
    "day" DATE NOT NULL,
    "resource_type" "UsageResourceType" NOT NULL,
    "provider" VARCHAR(64) NOT NULL DEFAULT 'none',
    "model" VARCHAR(160) NOT NULL DEFAULT 'none',
    "total_quantity" BIGINT NOT NULL DEFAULT 0,
    "total_input_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_output_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_cached_tokens" BIGINT NOT NULL DEFAULT 0,
    "total_estimated_pico_usd" BIGINT NOT NULL DEFAULT 0,
    "total_estimated_minor" BIGINT NOT NULL DEFAULT 0,
    "event_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "usage_aggregate_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_aggregate_monthly" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "resource_type" "UsageResourceType" NOT NULL,
    "total_quantity" BIGINT NOT NULL DEFAULT 0,
    "total_estimated_pico_usd" BIGINT NOT NULL DEFAULT 0,
    "total_estimated_minor" BIGINT NOT NULL DEFAULT 0,
    "event_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "usage_aggregate_monthly_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_reconciliation_runs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "event_total_quantity" BIGINT NOT NULL,
    "aggregate_total_quantity" BIGINT NOT NULL,
    "discrepancy_count" INTEGER NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "report_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_reconciliation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "usage_pricing_versions_provider_model_pricing_version_key" ON "usage_pricing_versions"("provider", "model", "pricing_version");

-- CreateIndex
CREATE UNIQUE INDEX "usage_events_idempotency_key_key" ON "usage_events"("idempotency_key");

-- CreateIndex
CREATE INDEX "usage_events_organization_id_resource_type_billing_period_s_idx" ON "usage_events"("organization_id", "resource_type", "billing_period_start", "billing_period_end");

-- CreateIndex
CREATE INDEX "usage_events_workspace_id_occurred_at_idx" ON "usage_events"("workspace_id", "occurred_at");

-- CreateIndex
CREATE INDEX "usage_events_root_execution_id_idx" ON "usage_events"("root_execution_id");

-- CreateIndex
CREATE INDEX "usage_events_user_id_occurred_at_idx" ON "usage_events"("user_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "usage_reservations_idempotency_key_key" ON "usage_reservations"("idempotency_key");

-- CreateIndex
CREATE INDEX "usage_reservations_organization_id_resource_type_status_exp_idx" ON "usage_reservations"("organization_id", "resource_type", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "usage_adjustments_idempotency_key_key" ON "usage_adjustments"("idempotency_key");

-- CreateIndex
CREATE INDEX "usage_adjustments_organization_id_created_at_idx" ON "usage_adjustments"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "usage_aggregate_daily_organization_id_day_idx" ON "usage_aggregate_daily"("organization_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "usage_aggregate_daily_organization_id_workspace_id_day_reso_key" ON "usage_aggregate_daily"("organization_id", "workspace_id", "day", "resource_type", "provider", "model");

-- CreateIndex
CREATE INDEX "usage_aggregate_monthly_organization_id_period_start_idx" ON "usage_aggregate_monthly"("organization_id", "period_start");

-- CreateIndex
CREATE UNIQUE INDEX "usage_aggregate_monthly_organization_id_period_start_resour_key" ON "usage_aggregate_monthly"("organization_id", "period_start", "resource_type");

-- CreateIndex
CREATE INDEX "usage_reconciliation_runs_organization_id_created_at_idx" ON "usage_reconciliation_runs"("organization_id", "created_at");

-- AddForeignKey
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_reservations" ADD CONSTRAINT "usage_reservations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_adjustments" ADD CONSTRAINT "usage_adjustments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_aggregate_daily" ADD CONSTRAINT "usage_aggregate_daily_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_aggregate_monthly" ADD CONSTRAINT "usage_aggregate_monthly_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_reconciliation_runs" ADD CONSTRAINT "usage_reconciliation_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
