-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "conversations_workspace_id_is_archived_updated_at_idx" ON "conversations"("workspace_id", "is_archived", "updated_at");

-- CreateIndex
CREATE INDEX "login_security_events_created_at_idx" ON "login_security_events"("created_at");

-- CreateIndex
CREATE INDEX "usage_events_organization_id_occurred_at_idx" ON "usage_events"("organization_id", "occurred_at");
