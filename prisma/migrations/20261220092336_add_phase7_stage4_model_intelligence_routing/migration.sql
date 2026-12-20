-- CreateEnum
CREATE TYPE "ModelAvailabilityStatus" AS ENUM ('AVAILABLE', 'DEGRADED', 'UNAVAILABLE', 'DISABLED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "RoutingStrategyMode" AS ENUM ('COST_OPTIMIZED', 'BALANCED', 'QUALITY_FIRST', 'LOW_LATENCY', 'USER_SELECTED');

-- CreateEnum
CREATE TYPE "ProviderHealthStatus" AS ENUM ('HEALTHY', 'DEGRADED', 'UNAVAILABLE', 'UNKNOWN');

-- CreateTable
CREATE TABLE "model_capability_profiles" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "model_id" VARCHAR(160) NOT NULL,
    "display_name" VARCHAR(200) NOT NULL,
    "availability_status" "ModelAvailabilityStatus" NOT NULL DEFAULT 'AVAILABLE',
    "privacy_class" VARCHAR(32) NOT NULL DEFAULT 'direct_cloud',
    "input_context_limit" INTEGER,
    "max_output_tokens" INTEGER,
    "input_modalities_json" JSONB NOT NULL,
    "output_modalities_json" JSONB NOT NULL,
    "tool_calling" BOOLEAN,
    "structured_output" BOOLEAN,
    "streaming" BOOLEAN,
    "json_mode" BOOLEAN,
    "vision" BOOLEAN,
    "image_input" BOOLEAN,
    "audio_input" BOOLEAN,
    "audio_output" BOOLEAN,
    "video_input" BOOLEAN,
    "reasoning" BOOLEAN,
    "coding_suitability" INTEGER,
    "long_context_suitability" BOOLEAN,
    "embedding" BOOLEAN,
    "quality_tier" INTEGER NOT NULL DEFAULT 3,
    "metadata_version" VARCHAR(64) NOT NULL,
    "last_verified_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_capability_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_routing_policies" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "policy_version" VARCHAR(64) NOT NULL DEFAULT '2026-12-v1',
    "default_mode" "RoutingStrategyMode" NOT NULL DEFAULT 'BALANCED',
    "allowed_providers_json" JSONB,
    "blocked_providers_json" JSONB,
    "allowed_models_json" JSONB,
    "blocked_models_json" JSONB,
    "preferred_provider" VARCHAR(64),
    "preferred_model" VARCHAR(160),
    "allow_user_override" BOOLEAN NOT NULL DEFAULT true,
    "allow_fallback" BOOLEAN NOT NULL DEFAULT true,
    "allow_cloud_fallback" BOOLEAN NOT NULL DEFAULT false,
    "allow_aggregator_fallback" BOOLEAN NOT NULL DEFAULT false,
    "require_known_cost" BOOLEAN NOT NULL DEFAULT false,
    "max_estimated_cost_minor" BIGINT,
    "max_context_tokens" INTEGER,
    "data_residency" VARCHAR(64),
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_routing_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_routing_preferences" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "preferred_provider" VARCHAR(64),
    "preferred_model" VARCHAR(160),
    "default_mode" "RoutingStrategyMode" NOT NULL DEFAULT 'BALANCED',
    "pin_model" BOOLEAN NOT NULL DEFAULT false,
    "response_style" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_routing_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routing_decisions" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "workspace_id" UUID,
    "user_id" UUID,
    "request_id" VARCHAR(128) NOT NULL,
    "task_category" VARCHAR(64) NOT NULL,
    "routing_mode" "RoutingStrategyMode" NOT NULL,
    "selected_provider" VARCHAR(64) NOT NULL,
    "selected_model" VARCHAR(160) NOT NULL,
    "estimated_input_tokens" INTEGER NOT NULL,
    "estimated_output_tokens" INTEGER NOT NULL,
    "estimated_cost_pico_usd" BIGINT NOT NULL DEFAULT 0,
    "estimated_cost_minor" BIGINT NOT NULL DEFAULT 0,
    "pricing_version" VARCHAR(64),
    "policy_version" VARCHAR(64) NOT NULL,
    "provider_health_state" "ProviderHealthStatus" NOT NULL DEFAULT 'UNKNOWN',
    "fallback_count" INTEGER NOT NULL DEFAULT 0,
    "fallback_triggered" BOOLEAN NOT NULL DEFAULT false,
    "latency_ms" INTEGER,
    "ttft_ms" INTEGER,
    "rejected_candidates_json" JSONB NOT NULL,
    "selection_reason" VARCHAR(500) NOT NULL,
    "usage_event_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routing_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_health_snapshots" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "model_id" VARCHAR(160) NOT NULL,
    "health_state" "ProviderHealthStatus" NOT NULL DEFAULT 'UNKNOWN',
    "sample_count" INTEGER NOT NULL DEFAULT 0,
    "error_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "timeout_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rate_limit_count" INTEGER NOT NULL DEFAULT 0,
    "auth_failure_count" INTEGER NOT NULL DEFAULT 0,
    "avg_latency_ms" INTEGER,
    "avg_ttft_ms" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provider_health_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "model_capability_profiles_provider_availability_status_idx" ON "model_capability_profiles"("provider", "availability_status");

-- CreateIndex
CREATE UNIQUE INDEX "model_capability_profiles_provider_model_id_key" ON "model_capability_profiles"("provider", "model_id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_routing_policies_organization_id_key" ON "organization_routing_policies"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_routing_preferences_user_id_key" ON "user_routing_preferences"("user_id");

-- CreateIndex
CREATE INDEX "routing_decisions_organization_id_created_at_idx" ON "routing_decisions"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "routing_decisions_workspace_id_created_at_idx" ON "routing_decisions"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "routing_decisions_user_id_created_at_idx" ON "routing_decisions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "routing_decisions_selected_provider_selected_model_idx" ON "routing_decisions"("selected_provider", "selected_model");

-- CreateIndex
CREATE UNIQUE INDEX "provider_health_snapshots_provider_model_id_key" ON "provider_health_snapshots"("provider", "model_id");

-- AddForeignKey
ALTER TABLE "organization_routing_policies" ADD CONSTRAINT "organization_routing_policies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_routing_preferences" ADD CONSTRAINT "user_routing_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_decisions" ADD CONSTRAINT "routing_decisions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_decisions" ADD CONSTRAINT "routing_decisions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
