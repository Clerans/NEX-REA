# PHASE 7 INITIAL AUDIT — NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-18  
**Baseline Commit:** `e292b9a` (`chore: add MIT license` on `main`)  
**Scope:** Stage 0 Repository Audit & Baseline Assessment for Enterprise SaaS Readiness  

---

## 1. Current Architecture

NEXVISION AI is a modular TypeScript monorepo (`npm` workspaces) structured as a modular monolith with background workers:

- **`apps/api`**: Express 5 HTTP/SSE composition root, Prisma ORM `7.10.1` (`PostgreSQL 16` + `pgvector`), Redis 7 (`ioredis`), BullMQ worker runtime (`worker.ts`), encrypted provider vault (`AES-256-GCM`), scrypt auth, and workspace/organization RBAC.
- **`apps/web`**: React 19 + Vite 8 + Tailwind CSS v4 + Radix UI SPA with route/component code splitting (`71.25 kB` initial entry bundle), HTTP-only cookie sessions, SSE streaming (`Last-Event-ID` reconnect), Projects/Documents/Memory, Sandboxed Artifacts, Model Hub, Usage, Agent Studio, Research, Coding Workspace, Workflow Builder, and Schedules.
- **Domain Packages (`packages/*`)**: `shared`, `observability`, `providers` (OpenAI, Anthropic, Gemini, OpenRouter, Ollama), `routing`, `conversations`, `artifacts`, `knowledge`, `memory`, `tools`, `mcp`, `agents`, `agent-profiles`, `browser`, `coding`, `workflows`.
- **Database & Migrations**: 8 additive Prisma migrations in `prisma/migrations` (`20261210185602_init_phase1` through `20261213151154_add_phase6_multiagent_workflows_schedules`), verified up to date.

---

## 2. Existing Feature Inventory

| Area | Implemented Capability | Source Evidence |
|---|---|---|
| Auth & Sessions | Registration, login, logout, refresh-token rotation + family reuse detection, brute-force lockout, HTTP-only cookies | `apps/api/src/routes/auth.ts`, `apps/api/src/auth/authService.ts`, `prisma/schema.prisma` (`User`, `Session`) |
| Organizations & Workspaces | Personal & Org workspaces, org creation, direct member add/update/remove (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`), `AuditLog` | `apps/api/src/routes/organizations.ts`, `apps/api/src/routes/workspaces.ts`, `apps/api/src/rbac/policy.ts` |
| Providers & Routing | 5 adapters, `AES-256-GCM` vault, SSRF/DNS-pinned fetch, manual/auto routing, org model policies, Redis circuit breakers | `packages/providers`, `packages/routing`, `apps/api/src/routes/routing.ts` |
| Conversations & Metering | Branching threads, SSE + `Last-Event-ID`, `BillingUsageRecord` (immutable trigger, `BigInt` pico-USD) & `UsageAnalyticsDaily` | `packages/conversations`, `apps/api/src/routes/usage.ts` |
| Knowledge & Memory | PDF/DOCX extraction, BullMQ worker, `pgvector` HNSW + FTS RRF hybrid search, project memory lifecycle | `packages/knowledge`, `packages/memory`, `apps/api/src/worker.ts` |
| Tools, MCP & Agents | Deny-by-default tool engine, SHA-256 approval integrity, MCP HTTP/`stdio`, bounded supervisor + specialist profiles | `packages/tools`, `packages/mcp`, `packages/agents`, `packages/agent-profiles` |
| Research, Coding & Automation | Isolated Playwright research, allowlisted `shell:false` coding workspace, DAG workflows, timezone-aware schedules | `packages/browser`, `packages/coding`, `packages/workflows` |

---

## 3. Existing SaaS Capabilities vs. Missing Capabilities

### Present
- Multi-tenant data model (`User`, `Organization`, `OrganizationMembership`, `Workspace`, `Role`, `Permission`, `RolePermission`, `AuditLog`).
- Immutable conversation token/cost ledger (`BillingUsageRecord`) and daily rollup (`UsageAnalyticsDaily`).
- Structured Pino logging with correlation IDs and `/api/v1/health/{live,ready,worker}` endpoints.

### Missing (Phase 7 Scope)
1. **Enterprise Multi-Tenancy Gaps:**
   - No `BILLING_ADMIN` org role or `WorkspaceMember` explicit per-workspace RBAC overrides (`EDITOR` / `VIEWER` currently only exist on `ProjectMember` or org-wide roles).
   - No email-based invitation workflow (`OrganizationInvitation` with hashed token, expiration, transactional acceptance).
   - No organization ownership transfer, organization suspension (`SUSPENDED` status enforcement), or workspace archival (`archivedAt`).
2. **Subscription & Billing Gaps:**
   - Zero subscription/billing models (`Plan`, `PlanFeature`, `Subscription`, `BillingCustomer`, `Invoice`, `Payment`, `BillingWebhookEvent`, `Entitlement`).
   - No payment provider adapter boundary or idempotent webhook processor.
3. **Usage Metering & Quota Gaps:**
   - `BillingUsageRecord` only meters **chat generations** (`conversationId` + `generationId` are required FKs). Tool executions, agent runs, browser research, workflow executions, document storage bytes, and background jobs are **not** metered into a unified `UsageEvent` ledger.
   - No plan-level soft/hard quota enforcement before expensive dispatch, and no concurrent atomic quota reservation.
4. **Enterprise Security Gaps:**
   - No MFA (`TOTP` enrollment, encrypted/hashed single-use recovery codes, org-level MFA enforcement).
   - No user-facing active session list / selective session revocation / login event history.
   - No email verification flow or SAML/OIDC SSO + SCIM boundary.
5. **Platform Administration & Operational Intelligence Gaps:**
   - No `PLATFORM_ADMIN` / `PLATFORM_SUPPORT` role separation or internal admin console (`/api/v1/admin/*`).
   - `packages/observability` has Pino logging, error normalization, and health probes, but no in-process Prometheus/JSON metrics registry (request latency histograms, error rates, provider latency, queue depth, DB/Redis pool metrics, billing reconciliation).
   - No documented/verified PostgreSQL backup & PITR/restore runbook or load/failure-recovery test suite.
   - No CI/CD pipeline (`.github/workflows` is absent).

---

## 4. Security Vulnerabilities & Risks

1. **Direct Member Add Without Consent (`organizations.ts`):** `POST /organizations/:orgId/members` immediately adds an existing user by email without an invitation/acceptance handshake.
2. **No Quota Backpressure:** Authenticated users can trigger unbounded concurrent document uploads, research sessions, or workflows beyond commercial plan limits.
3. **Missing MFA & Session Visibility:** Compromised passwords cannot be mitigated by TOTP MFA or user-initiated session revocation.
4. **Artifact Sandbox Origin:** `VITE_ARTIFACT_SANDBOX_ORIGIN` defaults to `""` (same-origin opaque `sandbox="allow-scripts"` iframe rather than a separate origin host for OS-level renderer process isolation).
5. **Coding & Browser Flags:** Must remain `false` in multi-tenant production unless isolated worker containers with network egress policies are provisioned.

---

## 5. Database, Scalability & Deployment Gaps

- **Database:** Missing tenant-scoped `OrganizationInvitation`, `WorkspaceMember`, billing/plan/invoice/webhook tables, canonical `UsageEvent` + `QuotaUsage` tables, `UserMfa` / `RecoveryCode` / `LoginEvent`, and `PlatformAuditLog` / `SupportSession`.
- **Performance/Scalability:** `LocalObjectStorage` is single-host disk only; multi-host API/worker scaling requires an S3-compatible object storage adapter.
- **Deployment:** No `.github/workflows` CI/CD gate; `docker-compose.prod.yml` lacks automated `pg_dump` backup/restore verification.

---

## 6. Dependencies & Package Vulnerabilities

- Baseline `npm audit` (verified `2026-12-18`): `0` info, `0` low, `0` moderate, **`3` high** (inherited from `prisma` CLI/dev dependency chain), `0` critical.
- `npm run typecheck`, `npm run build` (18 workspaces), and `npm test` (`35` files / `91` tests passed; `5` opt-in live-provider tests in `real-providers.test.ts` skipped without API keys) all pass on `e292b9a`.

---

## 7. Traceability Matrix

| Requirement | Existing Status | Evidence | Required Action |
|---|---|---|---|
| **Organizations** | Partial | `Organization`, `OrganizationMembership`, `Workspace` in `prisma/schema.prisma`; `organizations.ts`, `workspaces.ts` | Extend with `BILLING_ADMIN`, `OrganizationInvitation`, `WorkspaceMember`, ownership transfer, org suspension, workspace archival |
| **Subscriptions** | Missing | None in `prisma/schema.prisma` or `apps/api` | Design & implement `packages/billing` + Prisma models (`Plan`, `PlanFeature`, `Subscription`, `BillingCustomer`, `Invoice`, `Payment`, `BillingWebhookEvent`, `Entitlement`), payment adapter boundary, idempotent webhooks |
| **Usage metering** | Partial | `BillingUsageRecord` & `UsageAnalyticsDaily` (chat generations only) in `prisma/schema.prisma` & `usage.ts` | Extend with canonical `UsageEvent` + `QuotaCounter` covering chat, tools, agents, research, workflows, storage; atomic pre-dispatch quota checks without double-counting child agents |
| **Enterprise security** | Partial | `scrypt`, refresh-token rotation + family revocation, `AES-256-GCM` vault, SSRF defense | Add TOTP MFA + single-use hashed recovery codes, org MFA enforcement, session list/revocation, login event audit, email verification, SAML/OIDC boundary |
| **Observability** | Partial | `packages/observability` (Pino, correlation IDs, `runHealthChecks`), `/health/{live,ready,worker}` | Add metrics collector (API/provider/queue/DB/Redis/agent/billing latencies & counters), alerting thresholds, and admin telemetry endpoints |

---

## 8. Proposed Phase 7 Implementation Sequence

1. **Stage 1 — Enterprise Multi-Tenancy:** Org invitations, `BILLING_ADMIN` + `WorkspaceMember` roles, ownership transfer, org suspension, workspace archival, and cross-tenant/IDOR tests.
2. **Stage 2 — Subscription & Billing Engine:** `packages/billing` + additive Prisma migration, 6 configurable plans (`Free` → `Enterprise`), payment provider adapter + signed idempotent webhooks, trial/grace/past-due lifecycle.
3. **Stage 3 — Usage Metering & Quota Engine:** Canonical `UsageEvent` ledger across all billable operations, atomic quota reservation/enforcement, double-count prevention for delegated agents.
4. **Stage 4 — Model Intelligence & Cost Optimization:** Extend `@nexvision/routing` with context-window checks, suitability scoring, budget-aware routing, and recorded routing decisions.
5. **Stage 5 — Enterprise Security:** TOTP MFA, hashed recovery codes, org MFA policy, active session management & revocation, login auditing, email verification, and OIDC/SAML boundary.
6. **Stage 6 — Platform Administration Console:** Separate `PLATFORM_ADMIN` authorization, paginated `/api/v1/admin/*` endpoints, and admin UI pages.
7. **Stage 7 — Observability & Operational Intelligence:** Metrics registry, provider/queue/DB/Redis/billing dashboards & alert thresholds.
8. **Stage 8 — SaaS Onboarding & Customer Experience:** End-to-end onboarding wizard, plan selection, billing/usage UI, and team invitations.
9. **Stage 9 — Performance, Reliability & Disaster Recovery:** Backup/restore verification scripts (`pg_dump`/`pg_restore`), Redis/worker recovery, and concurrency/load tests.
10. **Stage 10 — Production Security & Deployment Gates:** Dedicated artifact sandbox origin config, S3-compatible object storage adapter, CI/CD workflow (`.github/workflows/ci.yml`), and dependency audit review.
11. **Stage 11 — Final Verification & Release Candidate:** Full regression, E2E, Docker production smoke, and final Phase 7 documentation.
