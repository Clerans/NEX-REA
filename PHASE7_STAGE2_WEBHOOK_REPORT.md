# PHASE 7 — STAGE 2 WEBHOOK REPORT

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-19  

---

## 1. Ingestion & Cryptographic Verification
- Mounted `/api/v1/billing/webhooks/:provider` before `/api/v1` cookie-session routers with `express.json({ verify })` preserving exact `req.rawBody` bytes.
- `verifyHmacWebhookSignature` validates HMAC-SHA256 signatures over `<timestamp>.<rawBody>` via `crypto.timingSafeEqual` and rejects stale timestamps outside `±300s` (`401`).

## 2. Idempotency & Concurrency Protection
- `BillingWebhookEvent` enforces `@@unique([provider, externalEventId])`.
- Concurrent duplicate webhook deliveries race safely: PostgreSQL unique constraint (`P2002`) short-circuits duplicate requests with `{ deduplicated: true }`, and conditional `updateMany({ where: { id, status: "RECEIVED" } })` prevents double execution.
- Failed webhook processing records `status: FAILED` + sanitized `errorMessage` (never leaking secrets) without acknowledging pre-persistence.
- Background lifecycle tick (`worker.ts`) handles elapsed trials, elapsed grace periods (`PAST_DUE` -> `EXPIRED`), and `CANCEL_AT_PERIOD_END` transitions every 30s.
