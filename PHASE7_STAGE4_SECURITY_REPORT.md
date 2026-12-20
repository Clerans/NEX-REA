# NEXVISION AI — Phase 7 / Stage 4: Security Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Policy Precedence, Tenant Isolation, Privacy Boundaries & Secret/Prompt Hygiene  

## 1. Verified Security Controls
1. **Organization Policy Precedence (`resolveEffectiveRoutingPolicy`):** Verified in both `packages/routing/src/intelligence.test.ts` and `phase7-stage4-routing.integration.test.ts`. Even when a user sets `preferredProvider: "gemini"` and `pinModel: true`, an organization `blockedProviders: ["gemini"]` policy rejects the pinned request (`422`) and blocks `gemini` during automatic evaluation.
2. **RBAC & Cross-Tenant Isolation:**
   - `GET /api/v1/organizations/:orgId/routing/policy` requires `org:read`.
   - `PATCH /api/v1/organizations/:orgId/routing/policy` requires `org:manage` and writes an immutable `AuditLog` entry (`routing.policy.updated`).
   - `GET /api/v1/organizations/:orgId/routing/analytics` requires `usage:read`.
   - Verified `403 Forbidden` for an authenticated non-member across all three endpoints.
3. **Privacy-Preserving Fallback (`selectOptimalModel`):** Fallback from `local` to `direct_cloud` requires `allowCloudFallback === true`, and `direct_cloud` to `aggregator` requires `allowAggregatorFallback === true`.
4. **Prompt & Credential Hygiene:** `RoutingDecision` stores token counts, costs, model IDs, and rejection reasons (`selectionReason` capped at 500 chars)—never raw prompts or decrypted provider keys.
