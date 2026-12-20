# NEXVISION AI — Phase 7 / Stage 7: Initial Observability Audit

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `a5bd0b0`  
**Audit Date:** 2026-12-20  

## 1. Existing Instrumentation Inventory
- **`packages/observability`:**
  - `logger.ts`: Pino 10.4.0 JSON logger with `DEFAULT_REDACT_PATHS` (`password`, `passwordHash`, `apiKey`, `secret`, `token`, `refreshToken`, `accessToken`, `encryptedSecret`, `encryptedDek`, `dek`, `masterKey`, auth/cookie headers).
  - `correlation.ts`: `resolveCorrelationId` (`x-correlation-id` / `x-request-id`).
  - `errorNormalization.ts`: `normalizeError` mapping `AppError` / Zod / unexpected errors into safe HTTP envelopes.
  - `health.ts`: `runHealthChecks` probe runner.
- **`apps/api`:**
  - `correlationId.ts` + `requestLogger.ts`: Assigns `req.correlationId` and emits a single `http_request` log on `res.on("finish")`.
  - `routes/health.ts`: Exposes `/api/v1/health/live`, `/api/v1/health/ready`, and `/api/v1/health/worker` (checking PostgreSQL `SELECT 1`, Redis `PING`, and `worker:documents:heartbeat`).

## 2. Gaps Identified for Stage 7
1. **Redaction Coverage:** `DEFAULT_REDACT_PATHS` did not yet redact Stage 5/6 fields (`totpSecret`, `manualSecret`, `recoveryCode`, `recoveryCodes`, `challengeToken`, `resetToken`, `verificationToken`, `idToken`, `authorizationHeader`).
2. **Metrics & Prometheus Exposition:** No centralized counter/histogram/gauge registry with bounded label cardinality or `/metrics` exposition.
3. **Distributed Tracing:** No W3C `traceparent` (`00-<traceId>-<spanId>-<flags>`) propagation across HTTP requests, `AsyncLocalStorage`, PostgreSQL/provider spans, or BullMQ background jobs.
4. **Error Tracking & Fingerprinting:** Errors were logged per request without centralized fingerprinting, deduplication, or operational error summary APIs.
5. **Dependency Health Granularity:** `/health/ready` and `/health/worker` existed, while `/health/dependencies` and `/health/workers` (reporting `healthy | degraded | unavailable | unknown | not_configured` without exposing connection strings) were missing.
6. **SLOs & Alerting:** No SLO/error-budget calculation from real metrics or alert-rule evaluation with cooldown/deduplication/recovery.
