# Database Migrations, Rollback & Recovery Guide — NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**ORM / Engine:** Prisma 7.10.1 (`prisma.config.ts`) + PostgreSQL 16  

---

## 1. Migration Inventory

| Migration | Scope | Additive / Destructive | Key Invariants & Triggers |
|---|---|---|---|
| `20261210185602_init_phase1` | Users, sessions, organizations, workspaces, roles, permissions, role_permissions, organization_memberships, provider_registry, provider_credentials, audit_logs | Additive (initial schema) | `workspaces_tenancy_xor_chk`, `roles_system_key_uidx` |
| `20261212163359_add_phase2_conversations_metering` | Conversations, conversation_branches, messages, generations, generation_events, model_preferences, billing_usage_records, usage_analytics_daily | **Strictly Additive** (zero Phase 1 drops/modifications) | `model_preferences_workspace_default_uidx`, `billing_usage_records_immutable_update_trg` (`prevent_billing_usage_update()`) |
| `20261212170611_add_phase3_projects_documents_artifacts` | Projects, project_members, project_documents, project_document_chunks, artifacts, artifact_versions, nullable `conversations.project_id` | **Strictly Additive** (zero Phase 1–2 drops/modifications) | `project_members_project_id_user_id_key`, `artifact_versions_artifact_id_version_number_key` |
| `20261213064135_add_phase4_document_intelligence` | `DocumentJob`, extended `DocumentStatus` enum (`UPLOADED`, `QUEUED`, `PROCESSING`, `INDEXING`, `COMPLETED`), chunk `pageNumber` & `sectionTitle` | **Strictly Additive** | Keeps `PENDING` column default to satisfy PostgreSQL `55P04`; idempotent `jobKey` unique index |
| `20261213064910_add_phase4_pgvector_hybrid_retrieval` | `CREATE EXTENSION IF NOT EXISTS vector`, chunk `tsv` (`tsvector`) + GIN index + backfill, `document_chunk_embeddings` | **Strictly Additive** | Partial HNSW cosine indexes (`1536`, `768`, `384`); dimension isolation enforced per model |
| `20261213065448_add_phase4_project_memory` | `MemoryType`, `MemoryStatus`, `project_memories`, `project_memory_history` | **Strictly Additive** | Project & document foreign-key cascades (`onDelete: Cascade`) |

---

## 2. Migration Safety Rules
1. Never run `prisma db push` or `prisma migrate reset` in staging or production.
2. Always generate migrations with `npx prisma migrate dev --name <name> --create-only`, inspect `migration.sql` for destructive `DROP`/`ALTER` statements, and apply via `npx prisma migrate deploy`.
3. Never modify or delete already-applied migration files.

---

## 3. Rollback & Recovery Procedures

### 3.1 Pre-Migration Snapshot (Required before Production Deploy)
```bash
docker compose exec -T postgres pg_dump -U nexvision -d nexvision_ai -Fc > backup_pre_migrate.dump
```

### 3.2 Rolling Back Phase 2 (`20261212163359_add_phase2_conversations_metering`)
Because Phase 2 is strictly additive, Phase 1 data remains untouched. If Phase 2 deployment must be rolled back:
1. Drain and stop `apps/api` instances so no new writes reach Phase 2 tables.
2. Restore from pre-migration `pg_dump` (preferred if any Phase 2 writes occurred that must be discarded) OR execute a forward-fix down-migration script removing only Phase 2 objects in reverse dependency order:
   ```sql
   DROP TRIGGER IF EXISTS "billing_usage_records_immutable_update_trg" ON "billing_usage_records";
   DROP FUNCTION IF EXISTS prevent_billing_usage_update();
   DROP TABLE IF EXISTS "usage_analytics_daily";
   DROP TABLE IF EXISTS "billing_usage_records";
   DROP TABLE IF EXISTS "model_preferences";
   DROP TABLE IF EXISTS "generation_events";
   DROP TABLE IF EXISTS "generations";
   DROP TABLE IF EXISTS "messages";
   DROP TABLE IF EXISTS "conversation_branches";
   DROP TABLE IF EXISTS "conversations";
   DROP TYPE IF EXISTS "RoutingMode";
   DROP TYPE IF EXISTS "GenerationStatus";
   DROP TYPE IF EXISTS "MessageStatus";
   DROP TYPE IF EXISTS "MessageRole";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261212163359_add_phase2_conversations_metering` before re-deploying a fixed migration.

### 3.3 Rolling Back Phase 3 (`20261212170611_add_phase3_projects_documents_artifacts`)
Because Phase 3 is strictly additive, Phase 1 and Phase 2 data remain intact:
1. Stop `apps/api` instances before reverting schema objects.
2. Restore from pre-migration `pg_dump` OR drop only Phase 3 tables/column/enums in reverse dependency order:
   ```sql
   DROP TABLE IF EXISTS "artifact_versions";
   DROP TABLE IF EXISTS "artifacts";
   DROP TABLE IF EXISTS "project_document_chunks";
   DROP TABLE IF EXISTS "project_documents";
   DROP TABLE IF EXISTS "project_members";
   ALTER TABLE "conversations" DROP COLUMN IF EXISTS "project_id";
   DROP TABLE IF EXISTS "projects";
   DROP TYPE IF EXISTS "ArtifactKind";
   DROP TYPE IF EXISTS "DocumentStatus";
   DROP TYPE IF EXISTS "ProjectRole";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261212170611_add_phase3_projects_documents_artifacts`.

### 3.4 Rolling Back Phase 4 (`20261213064135` → `20261213065448`)
All three Phase 4 migrations are additive and keep Phase 1–3 columns/data intact. Reverse order rollback:
1. Drain API and worker containers (`nexvision-worker`, `nexvision-api`).
2. Execute cleanup in reverse order or restore pre-migration `pg_dump`:
   ```sql
   DROP TABLE IF EXISTS "project_memory_history";
   DROP TABLE IF EXISTS "project_memories";
   DROP TYPE IF EXISTS "MemoryStatus";
   DROP TYPE IF EXISTS "MemoryType";

   DROP INDEX IF EXISTS "idx_doc_chunk_emb_hnsw_384";
   DROP INDEX IF EXISTS "idx_doc_chunk_emb_hnsw_768";
   DROP INDEX IF EXISTS "idx_doc_chunk_emb_hnsw_1536";
   DROP TABLE IF EXISTS "document_chunk_embeddings";
   DROP INDEX IF EXISTS "project_document_chunks_tsv_gin_idx";
   ALTER TABLE "project_document_chunks" DROP COLUMN IF EXISTS "tsv";

   DROP TABLE IF EXISTS "document_jobs";
   ALTER TABLE "project_document_chunks"
     DROP COLUMN IF EXISTS "page_number",
     DROP COLUMN IF EXISTS "section_title";
   ```
   *(Note: PostgreSQL does not remove added enum values on `DocumentStatus` without recreating the enum type; existing rows stay valid.)*
3. Mark each reverted migration via `npx prisma migrate resolve --rolled-back <migration_id>`.

### 3.5 Rolling Back Phase 5 (`20261213084146_add_phase5_tools_mcp_agents`)
Phase 5 is strictly additive across 16 tables and 10 enum types and does not alter Phase 1–4 tables or records. Reverse order rollback:
1. Drain API and worker containers (`nexvision-api`, `nexvision-worker`).
2. Drop Phase 5 tables and enums in reverse foreign-key dependency order inside a transaction or restore pre-migration `pg_dump`:
   ```sql
   DROP TABLE IF EXISTS "approval_decisions";
   DROP TABLE IF EXISTS "tool_approvals";
   DROP TABLE IF EXISTS "tool_execution_events";
   DROP TABLE IF EXISTS "tool_executions";
   DROP TABLE IF EXISTS "agent_run_events";
   DROP TABLE IF EXISTS "agent_steps";
   DROP TABLE IF EXISTS "agent_execution_budgets";
   DROP TABLE IF EXISTS "agent_runs";
   DROP TABLE IF EXISTS "tool_permissions";
   DROP TABLE IF EXISTS "organization_tool_policies";
   DROP TABLE IF EXISTS "workspace_tool_policies";
   DROP TABLE IF EXISTS "tool_definitions";
   DROP TABLE IF EXISTS "mcp_tools";
   DROP TABLE IF EXISTS "mcp_connections";
   DROP TABLE IF EXISTS "mcp_server_credentials";
   DROP TABLE IF EXISTS "mcp_servers";

   DROP TYPE IF EXISTS "AgentRunStatus";
   DROP TYPE IF EXISTS "ToolApprovalStatus";
   DROP TYPE IF EXISTS "ToolExecutionStatus";
   DROP TYPE IF EXISTS "ToolPolicyEffect";
   DROP TYPE IF EXISTS "ToolPermissionPolicy";
   DROP TYPE IF EXISTS "ToolExecutionMode";
   DROP TYPE IF EXISTS "ToolRiskLevel";
   DROP TYPE IF EXISTS "ToolSource";
   DROP TYPE IF EXISTS "McpServerStatus";
   DROP TYPE IF EXISTS "McpTransportType";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261213084146_add_phase5_tools_mcp_agents`.

### 3.6 Rolling Back Phase 6 (`20261213151154_add_phase6_multiagent_workflows_schedules`)
Phase 6 is strictly additive across 17 new tables, 9 new enum types, and nullable/additive columns on `agent_runs` and `ProjectMemoryType` without mutating Phase 1–5 records. Reverse order rollback:
1. Drain API and worker containers (`nexvision-api`, `nexvision-worker`).
2. Drop Phase 6 tables, columns, and enums in reverse foreign-key dependency order inside a transaction or restore pre-migration `pg_dump`:
   ```sql
   DROP TABLE IF EXISTS "schedule_executions";
   DROP TABLE IF EXISTS "automation_schedules";
   DROP TABLE IF EXISTS "workflow_node_executions";
   DROP TABLE IF EXISTS "workflow_executions";
   DROP TABLE IF EXISTS "workflow_versions";
   DROP TABLE IF EXISTS "workflows";
   DROP TABLE IF EXISTS "code_execution_records";
   DROP TABLE IF EXISTS "code_change_sets";
   DROP TABLE IF EXISTS "coding_workspaces";
   DROP TABLE IF EXISTS "repository_connections";
   DROP TABLE IF EXISTS "research_evidences";
   DROP TABLE IF EXISTS "research_sources";
   DROP TABLE IF EXISTS "browser_sessions";
   DROP TABLE IF EXISTS "agent_collaboration_events";
   DROP TABLE IF EXISTS "agent_tasks";
   DROP TABLE IF EXISTS "agent_profile_versions";
   DROP TABLE IF EXISTS "agent_profiles";

   ALTER TABLE "agent_runs"
     DROP CONSTRAINT IF EXISTS "agent_runs_parent_run_id_fkey",
     DROP COLUMN IF EXISTS "parent_run_id",
     DROP COLUMN IF EXISTS "depth",
     DROP COLUMN IF EXISTS "supervisor_plan_json",
     DROP COLUMN IF EXISTS "lease_owner",
     DROP COLUMN IF EXISTS "lease_expires_at",
     DROP COLUMN IF EXISTS "paused_at";

   DROP TYPE IF EXISTS "ScheduleTriggerType";
   DROP TYPE IF EXISTS "WorkflowExecutionStatus";
   DROP TYPE IF EXISTS "CodeChangeSetStatus";
   DROP TYPE IF EXISTS "CodingTaskStatus";
   DROP TYPE IF EXISTS "RepositoryProvider";
   DROP TYPE IF EXISTS "BrowserSessionStatus";
   DROP TYPE IF EXISTS "AgentTaskStatus";
   DROP TYPE IF EXISTS "AgentProfileCategory";
   ```
   *(Note: PostgreSQL does not remove added enum values on `AgentRunStatus` or `ProjectMemoryType` without recreating the enum types; existing rows remain valid.)*
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261213151154_add_phase6_multiagent_workflows_schedules`.

### 3.7 Rolling Back Phase 7 Stage 1 (`20261218174614_add_phase7_stage1_enterprise_multitenancy`)
Stage 1 is strictly additive across 3 new tables, 5 new enums, and additive status columns on `organizations` and `workspaces`. Reverse order rollback:
1. Drain API and worker containers.
2. Execute cleanup:
   ```sql
   DROP TABLE IF EXISTS "ownership_transfer_requests";
   DROP TABLE IF EXISTS "organization_invitations";
   DROP TABLE IF EXISTS "workspace_members";

   ALTER TABLE "workspaces"
     DROP COLUMN IF EXISTS "status",
     DROP COLUMN IF EXISTS "archived_at";

   ALTER TABLE "organizations"
     DROP COLUMN IF EXISTS "status",
     DROP COLUMN IF EXISTS "suspended_at",
     DROP COLUMN IF EXISTS "suspended_reason";

   DROP TYPE IF EXISTS "OwnershipTransferStatus";
   DROP TYPE IF EXISTS "InvitationStatus";
   DROP TYPE IF EXISTS "WorkspaceRole";
   DROP TYPE IF EXISTS "WorkspaceStatus";
   DROP TYPE IF EXISTS "OrganizationStatus";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261218174614_add_phase7_stage1_enterprise_multitenancy`.

### 3.8 Rolling Back Phase 7 Stage 2 (`20261218183400_add_phase7_stage2_subscription_billing`)
Stage 2 is strictly additive across 17 new tables and 8 new enum types without mutating Phase 1–7 Stage 1 data. Reverse order rollback:
1. Drain API and worker containers.
2. Drop Stage 2 tables and enums in reverse foreign-key dependency order:
   ```sql
   DROP TABLE IF EXISTS "billing_adjustments";
   DROP TABLE IF EXISTS "subscription_usages";
   DROP TABLE IF EXISTS "billing_ledger_entries";
   DROP TABLE IF EXISTS "billing_webhook_events";
   DROP TABLE IF EXISTS "refunds";
   DROP TABLE IF EXISTS "payment_attempts";
   DROP TABLE IF EXISTS "payments";
   DROP TABLE IF EXISTS "invoice_lines";
   DROP TABLE IF EXISTS "invoices";
   DROP TABLE IF EXISTS "entitlements";
   DROP TABLE IF EXISTS "subscription_events";
   DROP TABLE IF EXISTS "subscription_items";
   DROP TABLE IF EXISTS "subscriptions";
   DROP TABLE IF EXISTS "billing_customers";
   DROP TABLE IF EXISTS "plan_features";
   DROP TABLE IF EXISTS "plan_prices";
   DROP TABLE IF EXISTS "plans";

   DROP TYPE IF EXISTS "WebhookProcessingStatus";
   DROP TYPE IF EXISTS "RefundStatus";
   DROP TYPE IF EXISTS "PaymentStatus";
   DROP TYPE IF EXISTS "InvoiceStatus";
   DROP TYPE IF EXISTS "SubscriptionStatus";
   DROP TYPE IF EXISTS "BillingInterval";
   DROP TYPE IF EXISTS "PlanStatus";
   DROP TYPE IF EXISTS "PlanTier";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261218183400_add_phase7_stage2_subscription_billing`.

### 3.9 Rolling Back Phase 7 Stage 3 (`20261220080441_add_phase7_stage3_usage_metering_quotas`)
Stage 3 is strictly additive across 7 new tables and 4 new enum types without mutating Phase 1–7 Stage 2 data. Reverse order rollback:
1. Drain API and worker containers.
2. Drop Stage 3 tables and enums in reverse foreign-key dependency order:
   ```sql
   DROP TABLE IF EXISTS "usage_reconciliation_runs";
   DROP TABLE IF EXISTS "usage_aggregate_monthly";
   DROP TABLE IF EXISTS "usage_aggregate_daily";
   DROP TABLE IF EXISTS "usage_adjustments";
   DROP TABLE IF EXISTS "usage_reservations";
   DROP TABLE IF EXISTS "usage_events";
   DROP TABLE IF EXISTS "usage_pricing_versions";

   DROP TYPE IF EXISTS "UsageReservationStatus";
   DROP TYPE IF EXISTS "UsageActorType";
   DROP TYPE IF EXISTS "UsageUnit";
   DROP TYPE IF EXISTS "UsageResourceType";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261220080441_add_phase7_stage3_usage_metering_quotas`.

### 3.10 Rolling Back Phase 7 Stage 4 (`20261220092336_add_phase7_stage4_model_intelligence_routing`)
Stage 4 is strictly additive across 5 new tables and 3 new enum types without mutating Phase 1–7 Stage 3 data. Reverse order rollback:
1. Drain API and worker containers.
2. Execute cleanup:
   ```sql
   DROP TABLE IF EXISTS "provider_health_snapshots";
   DROP TABLE IF EXISTS "routing_decisions";
   DROP TABLE IF EXISTS "user_routing_preferences";
   DROP TABLE IF EXISTS "organization_routing_policies";
   DROP TABLE IF EXISTS "model_capability_profiles";

   DROP TYPE IF EXISTS "ProviderHealthStatus";
   DROP TYPE IF EXISTS "RoutingStrategyMode";
   DROP TYPE IF EXISTS "ModelAvailabilityStatus";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261220092336_add_phase7_stage4_model_intelligence_routing`.

### 3.11 Rolling Back Phase 7 Stage 5 (`20261220122031_add_phase7_stage5_enterprise_security`)
Stage 5 is strictly additive across 10 new tables, 3 new enums, and additive columns on `users` and `sessions`. Reverse order rollback:
1. Drain API and worker containers.
2. Execute cleanup:
   ```sql
   DROP TABLE IF EXISTS "federated_identities";
   DROP TABLE IF EXISTS "federated_identity_providers";
   DROP TABLE IF EXISTS "step_up_authorizations";
   DROP TABLE IF EXISTS "organization_security_policies";
   DROP TABLE IF EXISTS "login_security_events";
   DROP TABLE IF EXISTS "password_reset_tokens";
   DROP TABLE IF EXISTS "email_verification_tokens";
   DROP TABLE IF EXISTS "authentication_challenges";
   DROP TABLE IF EXISTS "mfa_recovery_codes";
   DROP TABLE IF EXISTS "user_mfa_configurations";

   ALTER TABLE "sessions"
     DROP COLUMN IF EXISTS "assurance_level",
     DROP COLUMN IF EXISTS "mfa_verified_at",
     DROP COLUMN IF EXISTS "last_step_up_at",
     DROP COLUMN IF EXISTS "device_browser",
     DROP COLUMN IF EXISTS "device_os",
     DROP COLUMN IF EXISTS "device_type";

   ALTER TABLE "users"
     DROP COLUMN IF EXISTS "email_verified_at",
     DROP COLUMN IF EXISTS "password_changed_at";

   DROP TYPE IF EXISTS "OrganizationMfaPolicy";
   DROP TYPE IF EXISTS "MfaLifecycleStatus";
   DROP TYPE IF EXISTS "AuthAssuranceLevel";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261220122031_add_phase7_stage5_enterprise_security`.

### 3.12 Rolling Back Phase 7 Stage 6 (`20261220132331_add_phase7_stage6_platform_admin_rbac`)
Stage 6 is strictly additive across 6 new tables and 1 enum without mutating Phase 1–7 Stage 5 data. Reverse order rollback:
1. Drain API and worker containers.
2. Execute cleanup:
   ```sql
   DROP TABLE IF EXISTS "support_access_requests";
   DROP TABLE IF EXISTS "platform_configurations";
   DROP TABLE IF EXISTS "platform_admin_memberships";
   DROP TABLE IF EXISTS "platform_role_permissions";
   DROP TABLE IF EXISTS "platform_permissions";
   DROP TABLE IF EXISTS "platform_roles";

   DROP TYPE IF EXISTS "SupportAccessStatus";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261220132331_add_phase7_stage6_platform_admin_rbac`.

### 3.13 Rolling Back Phase 7 Stage 8 (`20261220143425_add_phase7_stage8_onboarding_activation`)
Stage 8 is strictly additive across 3 new tables and 1 enum without mutating Phase 1–7 Stage 7 data. Reverse order rollback:
1. Drain API and worker containers.
2. Execute cleanup:
   ```sql
   DROP TABLE IF EXISTS "onboarding_notifications";
   DROP TABLE IF EXISTS "onboarding_step_events";
   DROP TABLE IF EXISTS "user_onboarding_progress";

   DROP TYPE IF EXISTS "OnboardingStatus";
   ```
3. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261220143425_add_phase7_stage8_onboarding_activation`.

### 3.14 Rolling Back Phase 7 Stage 9 (`20261220151439_add_phase7_stage9_performance_indexes`)
Stage 9 is strictly additive across 4 indexes without mutating table schemas or data. Reverse order rollback:
1. Execute cleanup:
   ```sql
   DROP INDEX IF EXISTS "audit_logs_created_at_idx";
   DROP INDEX IF EXISTS "conversations_workspace_id_is_archived_updated_at_idx";
   DROP INDEX IF EXISTS "usage_events_organization_id_occurred_at_idx";
   DROP INDEX IF EXISTS "login_security_events_created_at_idx";
   ```
2. Mark the rolled-back migration via `npx prisma migrate resolve --rolled-back 20261220151439_add_phase7_stage9_performance_indexes`.
