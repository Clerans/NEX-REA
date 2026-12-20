# NEXVISION AI — Phase 7 / Stage 7: Distributed Tracing Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Module:** `packages/observability/src/tracing.ts`, `apps/api/src/observability/telemetry.ts`  

## 1. W3C Trace Context & Async Propagation
- `TraceManager` uses Node.js `AsyncLocalStorage` to propagate 128-bit `traceId` and 64-bit `spanId` across asynchronous `await` boundaries, parsing incoming `traceparent` headers (`00-<traceId>-<spanId>-<flags>`) and echoing `x-trace-id`.
- `DocumentJobPayload` (`apps/api/src/documents/documentQueue.ts`) includes optional `traceparent` and `correlationId` fields for BullMQ job context propagation.
- **Correlation ID vs. Trace ID:** `correlationId` (`x-correlation-id`) identifies a logical user/API request; `traceId` links distributed parent-child spans across HTTP, database, and worker boundaries.

## 2. Sampling, Hygiene & Exporter Resilience
- Configurable `sampleRate` (`0..1`), bounded ring buffer (`maxSpans = 500`), and `SENSITIVE_ATTR_KEYS` stripping (`password`, `token`, `secret`, `apiKey`, `authorization`, `prompt`, `completion`, `content`, `body`).
- Optional `SpanExporter` flushes asynchronously with `exportTimeoutMs` (`1500ms`) so telemetry backend outages never block API requests (verified in `stage7.test.ts`).
