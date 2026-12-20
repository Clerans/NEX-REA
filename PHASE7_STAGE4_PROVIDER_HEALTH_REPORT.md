# NEXVISION AI — Phase 7 / Stage 4: Provider Health & Availability Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Modules:** `packages/routing/src/{circuitBreaker.ts,health.ts}`, `ProviderHealthSnapshot`  

## 1. Evidence-Based Health States
`ProviderHealthTracker` and `RoutingIntelligenceService.getProvidersHealth()` classify each provider/model into `HEALTHY`, `DEGRADED`, `UNAVAILABLE`, or `UNKNOWN` solely from observed request telemetry and Redis circuit-breaker state (`cb:provider:open_until:<provider>`):
- **Never Assumes Health from Key Presence:** Newly configured providers start as `UNKNOWN` until live request samples are recorded.
- **Credential vs. Infrastructure Separation:** `AUTH_FAILURE` outcomes are counted in `authFailureCount` without marking the entire provider globally `UNAVAILABLE`, whereas `TIMEOUT`, `SERVER_ERROR`, and `RATE_LIMIT` outcomes drive `errorRate` transitions to `DEGRADED` (`>= 25%`) and `UNAVAILABLE` (`>= 70%` with `>= 3` samples).
- **Sample Threshold for Latency:** `minLatencySamples = 3` ensures a single slow outlier never distorts `LOW_LATENCY` routing.

## 2. Persistent Health Snapshots & API
- `RoutingIntelligenceService.recordOutcome` upserts `provider_health_snapshots` with `healthState`, `sampleCount`, `errorRate`, `timeoutRate`, `rateLimitCount`, `authFailureCount`, `avgLatencyMs`, and `avgTtftMs`.
- Exposed to authenticated clients via `GET /api/v1/providers/health`.
