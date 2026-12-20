-- CreateEnum
CREATE TYPE "AuthAssuranceLevel" AS ENUM ('PASSWORD_ONLY', 'MFA_VERIFIED', 'STEP_UP_VERIFIED', 'FEDERATED_AUTHENTICATED');

-- CreateEnum
CREATE TYPE "MfaLifecycleStatus" AS ENUM ('DISABLED', 'PENDING_ENROLLMENT', 'ENABLED');

-- CreateEnum
CREATE TYPE "OrganizationMfaPolicy" AS ENUM ('MFA_OPTIONAL', 'MFA_REQUIRED_FOR_ADMINS', 'MFA_REQUIRED_FOR_ALL_MEMBERS');

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "assurance_level" "AuthAssuranceLevel" NOT NULL DEFAULT 'PASSWORD_ONLY',
ADD COLUMN     "device_browser" VARCHAR(64),
ADD COLUMN     "device_os" VARCHAR(64),
ADD COLUMN     "device_type" VARCHAR(32),
ADD COLUMN     "last_step_up_at" TIMESTAMP(3),
ADD COLUMN     "mfa_verified_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email_verified_at" TIMESTAMP(3),
ADD COLUMN     "password_changed_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "user_mfa_configurations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "MfaLifecycleStatus" NOT NULL DEFAULT 'DISABLED',
    "kms_provider" VARCHAR(64) NOT NULL,
    "kms_key_id" VARCHAR(256) NOT NULL,
    "key_version" INTEGER NOT NULL,
    "encrypted_dek" TEXT NOT NULL,
    "dek_iv" VARCHAR(64) NOT NULL,
    "dek_auth_tag" VARCHAR(64) NOT NULL,
    "encrypted_secret" TEXT NOT NULL,
    "secret_iv" VARCHAR(64) NOT NULL,
    "secret_auth_tag" VARCHAR(64) NOT NULL,
    "last_used_time_step" INTEGER,
    "enrolled_at" TIMESTAMP(3),
    "disabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_mfa_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" VARCHAR(128) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "authentication_challenges" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "purpose" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(512),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "authentication_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "login_security_events" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "organization_id" UUID,
    "session_id" UUID,
    "event_type" VARCHAR(80) NOT NULL,
    "outcome" VARCHAR(32) NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(512),
    "failure_reason" VARCHAR(200),
    "metadata_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_security_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_security_policies" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "mfa_policy" "OrganizationMfaPolicy" NOT NULL DEFAULT 'MFA_OPTIONAL',
    "require_verified_email" BOOLEAN NOT NULL DEFAULT false,
    "session_max_age_hours" INTEGER NOT NULL DEFAULT 168,
    "step_up_ttl_minutes" INTEGER NOT NULL DEFAULT 10,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_security_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_up_authorizations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "step_up_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "federated_identity_providers" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "slug" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(120) NOT NULL,
    "issuer_url" VARCHAR(512) NOT NULL,
    "client_id" VARCHAR(256) NOT NULL,
    "jwks_json" JSONB,
    "allow_auto_link" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "federated_identity_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "federated_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "subject" VARCHAR(256) NOT NULL,
    "email" VARCHAR(320),
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "federated_identities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_mfa_configurations_user_id_key" ON "user_mfa_configurations"("user_id");

-- CreateIndex
CREATE INDEX "mfa_recovery_codes_user_id_used_at_idx" ON "mfa_recovery_codes"("user_id", "used_at");

-- CreateIndex
CREATE UNIQUE INDEX "authentication_challenges_token_hash_key" ON "authentication_challenges"("token_hash");

-- CreateIndex
CREATE INDEX "authentication_challenges_user_id_expires_at_idx" ON "authentication_challenges"("user_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_verification_tokens_token_hash_key" ON "email_verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_verification_tokens_user_id_expires_at_idx" ON "email_verification_tokens"("user_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_expires_at_idx" ON "password_reset_tokens"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "login_security_events_user_id_created_at_idx" ON "login_security_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "login_security_events_organization_id_created_at_idx" ON "login_security_events"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "login_security_events_event_type_created_at_idx" ON "login_security_events"("event_type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "organization_security_policies_organization_id_key" ON "organization_security_policies"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "step_up_authorizations_token_hash_key" ON "step_up_authorizations"("token_hash");

-- CreateIndex
CREATE INDEX "step_up_authorizations_user_id_session_id_expires_at_idx" ON "step_up_authorizations"("user_id", "session_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "federated_identity_providers_slug_key" ON "federated_identity_providers"("slug");

-- CreateIndex
CREATE INDEX "federated_identities_user_id_idx" ON "federated_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "federated_identities_provider_id_subject_key" ON "federated_identities"("provider_id", "subject");

-- AddForeignKey
ALTER TABLE "user_mfa_configurations" ADD CONSTRAINT "user_mfa_configurations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "authentication_challenges" ADD CONSTRAINT "authentication_challenges_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "login_security_events" ADD CONSTRAINT "login_security_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_security_policies" ADD CONSTRAINT "organization_security_policies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_up_authorizations" ADD CONSTRAINT "step_up_authorizations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "federated_identity_providers" ADD CONSTRAINT "federated_identity_providers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "federated_identities" ADD CONSTRAINT "federated_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "federated_identities" ADD CONSTRAINT "federated_identities_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "federated_identity_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
