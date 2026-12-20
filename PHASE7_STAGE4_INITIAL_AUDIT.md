# NEXVISION AI — Phase 7 / Stage 4: Initial Routing Audit

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `a308f95`  
**Audit Date:** 2026-12-20  

## 1. Existing Routing Architecture
- **`packages/routing` (`@nexvision/routing`):**
  - `catalog.ts`: `ModelRegistry`, `DEFAULT_CATALOG_SEEDS`, `providerPrivacyClass` (`local`, `direct_cloud`, `aggregator`).
  - `circuitBreaker.ts`: `RedisCircuitBreaker` and `InMemoryCircuitBreaker` tracking provider failures (`cb:provider:failures:<provider>`, threshold 3, window 60s, cooldown 30s) and model unavailability (`cb:model:down:<provider>:<modelId>`).
  - `router.ts`: `ModelRouter` supporting `manual` and `auto` modes, `balanced`/`cost`/`latency` strategies, `InMemoryLatencyTracker` (EWMA), `isCandidateAllowedByOrgPolicy`, `isFallbackAllowedAcrossPrivacyBoundary`, and pre-stream bounded retries (`computeBackoffMs` with full jitter).
- **`packages/conversations/src/orchestrator.ts`:** `ConversationOrchestrator.startTurnGeneration` accepts `RoutingRequest`, calls `ModelRouter`, persists `Generation` & `GenerationEvent` records, and meters via `MeteringService` -> `PrismaMeteringRepository` -> `UsageQuotaService`.
- **`apps/api/src/routes/routing.ts`:** Exposes `GET /api/v1/workspaces/:workspaceId/models` and `PUT /api/v1/workspaces/:workspaceId/model-preferences` backed by `ModelPreference`.
- **`apps/web/src/pages/ModelHubPage.tsx`:** Displays provider registry, workspace credentials, model list, and `MANUAL`/`AUTO` + `balanced`/`cost`/`latency` preference controls.

## 2. Existing Provider Support, Capabilities & Pricing
- **Adapters (`packages/providers`):** `openai`, `anthropic`, `gemini`, `openrouter`, `ollama` sharing `AIProviderAdapter` with SSRF-safe fetch and AES-256-GCM vault credential resolution (`ProviderVaultService`).
- **Capability Metadata:** `ProviderCapabilities` currently tracks 6 flags (`streaming`, `tools`, `vision`, `reasoning`, `jsonMode`, `maxContextTokens`). It lacks `maxOutputTokens`, input/output modalities (`text`, `image`, `audio`, `video`), `structuredOutput`, `codingSuitability`, `longContextSuitability`, `embedding`, `availabilityStatus`, and `metadataVersion`/`lastVerifiedAt`.
- **Pricing Metadata:**
  - `DEFAULT_CATALOG_SEEDS` stores `pricingMicros` as JS numbers.
  - Stage 3 `packages/usage` introduced `UsagePricingVersion` and `computeTokenCostBigInt` (exact `BigInt` pico-USD and minor-unit cents).

## 3. Gaps & Missing Intelligence Capabilities
1. **No Task Classifier:** No deterministic task classification (`GENERAL_CHAT`, `CODING`, `REASONING`, `RESEARCH`, `DOCUMENT_ANALYSIS`, `SUMMARIZATION`, `STRUCTURED_OUTPUT`, `MULTIMODAL`, `TOOL_ORCHESTRATION`, `AGENT_EXECUTION`, etc.).
2. **No Context & Token Estimator:** Context size is not estimated before dispatch against `maxContextTokens`, risking avoidable provider overflow errors.
3. **No Centralized Routing Policy Precedence:** Organization-level `OrganizationRoutingPolicy` (with max cost, max context, allowed/blocked providers/models, fallback rules, residency) and user-level `UserRoutingPreference` (`COST_OPTIMIZED`, `BALANCED`, `QUALITY_FIRST`, `LOW_LATENCY`, `USER_SELECTED`) are not persisted as separate first-class policy entities with `Platform > Organization > User` precedence.
4. **No Cost-Aware Quota Integration in Routing:** Candidate selection does not filter out unknown-cost models under strict budget caps or verify `UsageQuotaService` remaining quota before dispatch.
5. **No Auditable Routing Decision Ledger or Analytics:** Routing selections and rejected candidates are not persisted to PostgreSQL for traceability to `UsageEvent` or latency/fallback/TTFT analytics.
6. **Health & Latency Granularity:** Circuit breaker tracks binary open/closed state but lacks `HEALTHY`/`DEGRADED`/`UNAVAILABLE`/`UNKNOWN` snapshots, error/timeout/rate-limit/auth-failure separation, and TTFT/duration telemetry.

## 4. Security Concerns Addressed in Stage 4 Design
- User preferences must never override organization `blockedProviders`/`blockedModels` or subscription entitlements.
- Fallback must never cross privacy boundaries (`local` -> `direct_cloud`, `direct_cloud` -> `aggregator`) or exceed organization `maxEstimatedCostMinor` / `UsageQuotaService` bounds.
- Invalid credentials must never silently trigger fallback unless an authorized alternate credential exists, and routing decision logs must never store raw prompts or provider secrets.
