# NEXVISION AI — Phase 7 / Stage 4: Model Registry Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Module:** `packages/routing/src/capabilities.ts` & `ModelCapabilityProfile`  

## 1. Normalized Capability Profile
Every model in `@nexvision/routing` and `model_capability_profiles` exposes a normalized contract:
- Identity & status: `provider`, `modelId`, `displayName`, `availabilityStatus` (`AVAILABLE`, `DEGRADED`, `UNAVAILABLE`, `DISABLED`, `UNKNOWN`), `privacyClass` (`local`, `direct_cloud`, `aggregator`), `metadataVersion`, `lastVerifiedAt`.
- Context & output bounds: `inputContextLimit`, `maxOutputTokens`.
- Modality & feature flags (`boolean | null`): `toolCalling`, `structuredOutput`, `streaming`, `jsonMode`, `vision`, `imageInput`, `audioInput`, `audioOutput`, `videoInput`, `reasoning`, `longContextSuitability`, `embedding`.
- Suitability & quality tier: `codingSuitability` (`0..100` or `null`), `qualityTier` (`1..5`).

## 2. Fail-Closed Unknown Capability Handling
- `normalizeCatalogEntry` preserves unverified capability flags as `null` rather than defaulting them to `true`.
- `evaluateModelCapabilities` treats `null` as an unknown capability and **rejects** the candidate whenever that capability is strictly required (`toolCalling: true`, `vision: true`, etc.), preventing unsupported capabilities from being routed to dynamically discovered or custom models.
- Default catalog entries (`gpt-4.1`, `gpt-4.1-mini`, `claude-sonnet-4-5`, `claude-haiku-4-5`, `gemini-2.5-flash`, `gemini-2.5-pro`) are seeded idempotently in `apps/api/src/db/seed.ts`.
