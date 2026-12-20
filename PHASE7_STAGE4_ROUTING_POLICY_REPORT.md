# NEXVISION AI — Phase 7 / Stage 4: Routing Policy & Precedence Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Modules:** `packages/routing/src/{classifier.ts,intelligenceEngine.ts}`, `apps/api/src/routing/routingIntelligenceService.ts`  

## 1. Policy Precedence Matrix
`resolveEffectiveRoutingPolicy` enforces strict hierarchical precedence:

| Layer | Authority | Can Be Overridden By Lower Layer? |
|---|---|---|
| **1. Platform Entitlements** | Subscription plan & system adapters | Never |
| **2. Organization Routing Policy** | `OrganizationRoutingPolicy` (`org:manage` RBAC) | Only `defaultMode` / `preferredProvider` if `allowUserOverride = true`; `blockedProviders`, `allowedProviders`, `blockedModels`, `allowedModels`, `maxEstimatedCostMinor`, `maxContextTokens`, `requireKnownCost`, and fallback rules are **never** overridable |
| **3. User Routing Preference** | `UserRoutingPreference` (`/users/me/routing/preferences`) | Can set `defaultMode`, `preferredProvider`, `preferredModel`, `pinModel` within Org bounds |
| **4. Request Overrides** | Per-request `requestMode` / `requestPinned` | Must satisfy Org + Platform constraints; rejected (`422`) if pinned to a prohibited model |

## 2. Deterministic Task Classification
`classifyTask` maps requests into 14 categories (`GENERAL_CHAT`, `REASONING`, `CODING`, `DEBUGGING`, `RESEARCH`, `DOCUMENT_ANALYSIS`, `DATA_ANALYSIS`, `SUMMARIZATION`, `WRITING`, `TRANSLATION`, `MULTIMODAL`, `TOOL_ORCHESTRATION`, `AGENT_EXECUTION`, `STRUCTURED_OUTPUT`) without extra LLM calls or sensitive personal attributes.

## 3. Explainable & Auditable Decisions
Every evaluation persists a `RoutingDecision` row recording `taskCategory`, `routingMode`, `selectedProvider`, `selectedModel`, `estimatedInputTokens`, `estimatedOutputTokens`, `estimatedCostPicoUsd`, `estimatedCostMinor`, `pricingVersion`, `policyVersion`, `providerHealthState`, `rejectedCandidatesJson`, and `selectionReason`—without storing raw user prompts or provider secrets.
