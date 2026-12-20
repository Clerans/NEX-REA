# NEXVISION AI — Phase 7 / Stage 4: Cost Optimization Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Integration:** `@nexvision/routing` + Stage 3 `@nexvision/usage` (`computeTokenCostBigInt`, `resolvePricingRecord`)  

## 1. Exact `BigInt` Cost Estimation
- `selectOptimalModel` reuses `resolvePricingRecord` and `computeTokenCostBigInt` from `@nexvision/usage`—zero duplicate monetary math and zero floating-point totals.
- Estimates are computed from `estimateContextTokens` (`systemPrompt`, `historyTexts`, `userInput`, `toolDefinitionsJson`, `retrievedExcerpts`, `expectedOutputTokens`) and stamped with `pricingVersion` (`2026-12-v1`).
- Under `COST_OPTIMIZED`, candidates are scored within mandatory capability, context, and policy constraints, guaranteeing a cheaper model is never selected if it lacks a required capability (e.g., `reasoning` or `toolCalling`).

## 2. Strict Budget & Unknown-Cost Controls
- When `OrganizationRoutingPolicy.requireKnownCost === true` or `maxEstimatedCostMinor !== null`, candidates lacking verified pricing (`costKnown === false`) are explicitly rejected.
- Candidates exceeding `maxEstimatedCostMinor` or `remainingQuotaMinor` are rejected prior to dispatch.

## 3. Context Window Pre-Check & Controlled Reduction
- `checkContextWindow` validates `totalInputTokens <= inputContextLimit` and `expectedOutputTokens <= maxOutputTokens` before provider dispatch.
- `reduceContextToFit` drops lowest-priority retrieved excerpts first and oldest history turns second—**never** stripping mandatory system instructions, user prompts, or tool definitions.
