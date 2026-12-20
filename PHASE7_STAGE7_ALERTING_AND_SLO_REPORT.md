# NEXVISION AI — Phase 7 / Stage 7: Alerting & SLO Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Modules:** `packages/observability/src/{slo.ts,alerts.ts}`, `apps/api/src/observability/telemetry.ts`  

## 1. Configurable SLOs (`evaluatePlatformSlos`)
- **API Availability (non-5xx):** Target `0.995` (`non_5xx_requests / total_requests`), reporting `windowComplete: false` and `status: "INSUFFICIENT_DATA"` whenever `sampleCount < minSamplesRequired` (default `20`).
- **API Latency P95:** Target `1500 ms` (`http_request_duration_ms_p95`), computed from live histogram buckets.

## 2. Alert Rules, Deduplication & Recovery (`AlertEngine`)
Configured rules in `createPlatformTelemetry`:
- `api_5xx_spike` (`CRITICAL`, threshold `10`)
- `worker_heartbeat_missing` (`WARNING`, threshold `45_000 ms`)
- `queue_failed_backlog` (`WARNING`, threshold `10` failed jobs)
- `provider_unavailable` (`WARNING`, threshold `1` `UNAVAILABLE` provider snapshot)

Alerts deduplicate within `cooldownMs` (`300_000 ms`), transition to `RESOLVED` on recovery, and dispatch through `AlertNotificationAdapter` (explicit no-op unless an external Slack/PagerDuty/email adapter is wired).
