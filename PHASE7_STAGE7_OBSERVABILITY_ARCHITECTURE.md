# NEXVISION AI — Phase 7 / Stage 7: Observability Architecture

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Structured Logging, Metrics, W3C Distributed Tracing, Error Tracking, Health Checks, SLOs & Alerting  

## 1. Signal Architecture
1. **Unified Structured Logging (`packages/observability/src/logger.ts`):**
   - Extends `DEFAULT_REDACT_PATHS` with `totpSecret`, `manualSecret`, `recoveryCode`, `recoveryCodes`, `challengeToken`, `resetToken`, `verificationToken`, `idToken`, `clientSecret`, `webhookSecret`, and nested `*.` wildcards.
   - Standardizes event names (`api.request.completed`, `api.request.failed`, `worker.job.*`, `provider.request.*`, etc.) with `correlationId` and `traceId` when active.
2. **Bounded-Cardinality Metrics (`packages/observability/src/metrics.ts`):**
   - `MetricsRegistry` supporting Counter, Gauge, and Histogram (with fixed buckets) and `formatPrometheusText()`.
   - Strictly enforces bounded label sets (`route` normalized, `method`, `status_class`, `provider`, `queue`, `outcome`)—rejecting or omitting unbounded tenant/user/raw-URL labels.
3. **W3C Trace Context Distributed Tracing (`packages/observability/src/tracing.ts`):**
   - `AsyncLocalStorage`-backed `TraceManager` generating 128-bit `traceId` and 64-bit `spanId`, parsing/injecting W3C `traceparent` headers and BullMQ job payloads (`traceparent` + `correlationId`).
   - Configurable `sampleRate` (`0..1`), bounded in-memory span ring buffer (`maxSpans = 500`), zero sensitive prompt/credential attributes, and non-blocking optional OTLP HTTP/JSON export with timeout + bounded retries so telemetry outages never block API requests.
   - **Correlation ID vs. Trace ID:** `correlationId` (`x-correlation-id`) identifies a logical request chain for user/support lookup; `traceId` (128-bit W3C hex) links parent-child execution spans across services and async BullMQ workers.
4. **Centralized Error Tracking (`packages/observability/src/errorTracker.ts`):**
   - Fingerprints errors by `(category, code, normalizedMessage/topFrame)`, deduplicates floods, separates `EXPECTED_BUSINESS` vs `UNEXPECTED_SYSTEM` failures, and caps retained groups.
5. **SLOs & Alerting (`packages/observability/src/{slo.ts,alerts.ts}`):**
   - Evaluates configurable SLOs (API availability, API latency p95, error rate, worker reliability) from live `MetricsRegistry` + operational counts, explicitly reporting `windowComplete: false` when sample counts are below threshold.
   - `AlertEngine` evaluates threshold rules with deduplication, cooldown, and recovery transitions via a `NotificationAdapter` boundary (never claiming external Slack/email delivery unless configured).
6. **Platform RBAC Protected APIs & `/admin/observability`:**
   - Protected by `requirePlatformPermission(prisma, "platform.dashboard.read")` / `"platform.config.manage"`.
