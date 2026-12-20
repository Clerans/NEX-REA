# NEXVISION AI — Phase 7 / Stage 7: Unified Structured Logging Standard

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Module:** `packages/observability/src/logger.ts`, `apps/api/src/middleware/requestLogger.ts`  

## 1. Standard Log Schema
- `time` (ISO-8601), `level`, `service` (`nexvision-api` / `nexvision-worker`), `env`, `event` (`api.request.completed`, `api.request.failed`, `worker.job.*`, etc.), `correlationId`, `traceId` (when inside an active W3C span), `method`, `path`, `statusCode`, `durationMs`, `userId`.

## 2. Redaction Boundary (`DEFAULT_REDACT_PATHS`)
Redacts at the Pino serialization boundary (`[REDACTED]`):
- Headers: `req.headers.authorization`, `req.headers.cookie`, `req.headers["x-api-key"]`, `res.headers["set-cookie"]`.
- Credentials & Identity Secrets (top-level and `*.` nested): `password`, `passwordHash`, `apiKey`, `secret`, `token`, `refreshToken`, `accessToken`, `encryptedSecret`, `encryptedDek`, `dek`, `masterKey`, `totpSecret`, `manualSecret`, `recoveryCode`, `recoveryCodes`, `challengeToken`, `resetToken`, `verificationToken`, `idToken`, `clientSecret`, `webhookSecret`.
- Verified in `packages/observability/src/stage7.test.ts`.
