# NEXVISION AI — Phase 7 / Stage 4: Architecture Design

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Target:** Model Intelligence, Policy-Driven Routing, Provider Health, Cost Optimization & Benchmarking  

## 1. Layered Architecture
Stage 4 extends `@nexvision/routing` (domain logic, pure functions, deterministic scoring & policy evaluation) and wires persistence, health telemetry, quota checks, and analytics into `apps/api`:

1. **Normalized Model Capability Registry (`packages/routing/src/capabilities.ts`):**
   - `NormalizedModelCapability` extending `CatalogModelEntry` with `availabilityStatus` (`AVAILABLE | DEGRADED | UNAVAILABLE | DISABLED | UNKNOWN`), `inputContextLimit`, `maxOutputTokens`, `inputModalities`, `outputModalities`, `toolCalling`, `structuredOutput`, `streaming`, `jsonMode`, `vision`, `imageInput`, `audioInput`, `audioOutput`, `videoInput`, `reasoning`, `codingSuitability`, `longContextSuitability`, `embedding`, `metadataVersion`, `lastVerifiedAt`.
   - Unknown capabilities remain `null` (`UNKNOWN`), never assumed `true`.

2. **Deterministic Task Classifier (`packages/routing/src/classifier.ts`):**
   - Classifies requests into `GENERAL_CHAT`, `REASONING`, `CODING`, `DEBUGGING`, `RESEARCH`, `DOCUMENT_ANALYSIS`, `DATA_ANALYSIS`, `SUMMARIZATION`, `WRITING`, `TRANSLATION`, `MULTIMODAL`, `TOOL_ORCHESTRATION`, `AGENT_EXECUTION`, `STRUCTURED_OUTPUT` using explicit hints, agent profile slug, workflow context, modalities, tool requirements, and context size—zero extra LLM calls and zero sensitive personal attributes.

3. **Context & Token Estimator (`packages/routing/src/contextEstimator.ts`):**
   - Conservatively estimates input tokens across system prompt, history, user messages, tool definitions, retrieved excerpts, and expected output tokens.
   - Detects overflow prior to dispatch and provides structured `ContextOverflowError` or controlled reduction strategies (preserving mandatory system instructions and tool definitions).

4. **Policy Precedence & Cost-Aware Selection Engine (`packages/routing/src/intelligenceEngine.ts`):**
   - Enforces strict precedence: **Platform Entitlements > OrganizationRoutingPolicy > UserRoutingPreference > Request Overrides**.
   - Modes: `COST_OPTIMIZED`, `BALANCED`, `QUALITY_FIRST`, `LOW_LATENCY`, `USER_SELECTED`.
   - Integrates Stage 3 `@nexvision/usage` (`computeTokenCostBigInt`, `resolvePricingRecord`) to compute `BigInt` estimated pico-USD and minor-unit cents, excluding unknown-cost candidates when `requireKnownCost` or `maxEstimatedCostMinor` is active.
   - Produces explainable `RoutingDecisionResult` with selected candidate, rejected candidates + reasons, pricing version, policy version, health state, and fallback list.

5. **Provider Health & Latency Intelligence (`packages/routing/src/health.ts` + `ProviderHealthSnapshot`):**
   - Separates `HEALTHY`, `DEGRADED`, `UNAVAILABLE`, and `UNKNOWN` states using rolling window request samples, TTFT, total duration, error rate, timeout rate, rate-limit hits, and auth failures (distinguishing bad credentials from provider outages).

6. **Database Models (`prisma/schema.prisma` additive migration):**
   - `ModelCapabilityProfile`: Normalized, versioned model capabilities & availability.
   - `OrganizationRoutingPolicy`: Org-scoped allowed/blocked providers & models, mode, budget cap, max context, fallback/residency rules, policy version.
   - `UserRoutingPreference`: User-scoped preferred provider/model, default mode, pinning, response style.
   - `RoutingDecision`: Auditable decision log (`decisionId`, `organizationId`, `workspaceId`, `userId`, `requestId`, `taskCategory`, `selectedProvider`, `selectedModel`, `estimatedCostPicoUsd`, `estimatedCostMinor`, `pricingVersion`, `policyVersion`, `fallbackCount`, `rejectedCandidatesJson`, `selectionReason`, `latencyMs`, `ttftMs`, `usageEventId`).
   - `ProviderHealthSnapshot`: Periodic/rolling provider+model health telemetry.

7. **API & Frontend:**
   - Endpoints: `GET /api/v1/models`, `GET /api/v1/models/capabilities`, `GET /api/v1/models/:modelId`, `GET /api/v1/providers/health`, `GET/PATCH /api/v1/organizations/:orgId/routing/policy`, `GET /api/v1/organizations/:orgId/routing/analytics`, `GET/PATCH /api/v1/users/me/routing/preferences`.
   - Frontend: Upgrade `ModelHubPage.tsx` with capability matrix, provider health badges, routing mode/policy configuration, user preferences, and routing analytics.
