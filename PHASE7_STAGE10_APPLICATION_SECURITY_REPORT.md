# PHASE 7 / STAGE 10 — Application & Frontend Security Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Express & API Security Controls (`apps/api/src/app.ts`)

- `x-powered-by` disabled; `trust proxy` set to `1` in production.
- `helmet` configured with `defaultSrc: ["'none'"]`, `frameAncestors: ["'none'"]`, `crossOriginResourcePolicy: "same-origin"`.
- Explicit CORS allowlist (`config.appOrigin`, `credentials: true`), `express.json({ limit: "2mb" })`, Redis-backed `apiLimiter` & `authLimiter`, and centralized `errorHandler` redacting stack traces.
- SSRF protection (`ssrfFetch`), AES-256-GCM `EnvelopeVault`, scrypt password hashing, TOTP MFA + single-use recovery codes, refresh-token rotation + family reuse detection, and server-side RBAC.

## 2. Frontend Security (`apps/web/nginx.conf`, `apps/web`)

- HTTP-only secure cookie sessions (zero auth tokens in `localStorage`).
- Nginx `server_tokens off`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, strict `Content-Security-Policy`, and `proxy_buffering off` for SSE streams.
- Verified zero server secrets (`NEXVISION_MASTER_KEY`, `postgresql://`) in `apps/web/dist/assets/*.js`.
