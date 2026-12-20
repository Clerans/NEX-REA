-- CreateEnum
CREATE TYPE "OnboardingStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'EMAIL_VERIFICATION_REQUIRED', 'SECURITY_SETUP_REQUIRED', 'ORGANIZATION_SETUP_REQUIRED', 'WORKSPACE_SETUP_REQUIRED', 'PROVIDER_SETUP_REQUIRED', 'FIRST_INTERACTION_REQUIRED', 'COMPLETED', 'SKIPPED', 'BLOCKED');

-- CreateTable
CREATE TABLE "user_onboarding_progress" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "journey_type" VARCHAR(32) NOT NULL DEFAULT 'INDIVIDUAL',
    "current_step" VARCHAR(64) NOT NULL DEFAULT 'account_security',
    "status" "OnboardingStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "completed_steps_json" JSONB NOT NULL DEFAULT '[]',
    "skipped_steps_json" JSONB NOT NULL DEFAULT '[]',
    "tour_completed" BOOLEAN NOT NULL DEFAULT false,
    "first_interaction_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "last_activity_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata_json" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_onboarding_progress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_step_events" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID,
    "event_key" VARCHAR(160) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "step_id" VARCHAR(64),
    "metadata_json" JSONB,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "onboarding_step_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "notification_key" VARCHAR(160) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "status" VARCHAR(48) NOT NULL DEFAULT 'DEFERRED_NO_PROVIDER',
    "metadata_json" JSONB,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "onboarding_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_onboarding_progress_user_id_key" ON "user_onboarding_progress"("user_id");

-- CreateIndex
CREATE INDEX "user_onboarding_progress_status_updated_at_idx" ON "user_onboarding_progress"("status", "updated_at");

-- CreateIndex
CREATE INDEX "onboarding_step_events_event_type_occurred_at_idx" ON "onboarding_step_events"("event_type", "occurred_at");

-- CreateIndex
CREATE INDEX "onboarding_step_events_organization_id_occurred_at_idx" ON "onboarding_step_events"("organization_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_step_events_user_id_event_key_key" ON "onboarding_step_events"("user_id", "event_key");

-- CreateIndex
CREATE INDEX "onboarding_notifications_user_id_created_at_idx" ON "onboarding_notifications"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_notifications_user_id_notification_key_key" ON "onboarding_notifications"("user_id", "notification_key");

-- AddForeignKey
ALTER TABLE "user_onboarding_progress" ADD CONSTRAINT "user_onboarding_progress_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_step_events" ADD CONSTRAINT "onboarding_step_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_notifications" ADD CONSTRAINT "onboarding_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
