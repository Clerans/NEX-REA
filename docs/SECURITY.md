# NEXVISION AI — Security Model, Assumptions & Decisions (Phase 1)

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Foundational Security Architecture (Phase 1)  

---

## 1. Threat Model & Trust Boundaries

1. **Client Boundary (`apps/web` / external HTTP callers):** Untrusted input. Every request body, query, and route UUID parameter is validated with Zod before reaching business logic.
2. **Database Boundary (PostgreSQL):** Stores salted `scrypt` password hashes, SHA-256 refresh token digests, and AES-256-GCM envelope-encrypted provider secrets. **Master encryption keys (KEKs) are never stored in PostgreSQL.**
3. **Cache / Rate-Limit Boundary (Redis):** Stores ephemeral sliding-window rate-limit counters and login brute-force lockouts. No plaintext API keys or session secrets are written to Redis.
4. **External Upstream Boundary (Provider URLs & future Webhooks/MCP):** Protected by `validateExternalUrl` and `safeFetchWithSsrf` to prevent Server-Side Request Forgery (SSRF), DNS rebinding, and unbounded response memory exhaustion.

---

## 2. Cryptographic Controls & Key Management

### 2.1 Password Hashing (`packages/shared/src/crypto/password.ts`)
- Uses Node.js native `crypto.scrypt` (`N=16384`, `r=8`, `p=1`, `64`-byte derived key) with a fresh `16`-byte cryptographic random salt (`crypto.randomBytes(16)`) per password.
- Verified with `crypto.timingSafeEqual` to eliminate timing side channels.

### 2.2 Envelope Encryption & KMS Boundary (`packages/shared/src/crypto/vault.ts`)
- **Two-Tier Envelope Architecture:**
  1. Each credential generates a unique random 256-bit Data Encryption Key (**DEK**), immediately zeroed (`dek.fill(0)`) after encryption/decryption.
  2. The plaintext credential is encrypted with **AES-256-GCM** using the DEK, a fresh 96-bit nonce (`secretIv`), and authenticated additional data (`AAD = nexvision:secret:v1:<workspaceId>:<providerId>`).
  3. The DEK is wrapped by a `KmsProvider` interface (`wrapDek` / `unwrapDek`) using the active Key Encryption Key (**KEK**) and `AAD = nexvision:dek:v<keyVersion>:<workspaceId>:<providerId>`.
- **Key Versioning & Rotation:** `LocalMasterKeyKmsProvider` supports multiple versioned KEKs (`NEXVISION_MASTER_KEY` + `NEXVISION_PREVIOUS_MASTER_KEYS`) so existing secrets remain decryptable during KEK rotation while new writes encrypt under `activeKeyVersion`.
- **Cloud KMS Integration Boundary:** `KmsProvider` is async and transport-agnostic (`kmsProvider`, `kmsKeyId`, `keyVersion` persisted per row), enabling drop-in replacement with AWS KMS, GCP Cloud KMS, or Azure Key Vault without altering database schemas or callers.
- **Zero Plaintext Exposure:** API endpoints accept `apiKey` as write-only input and return only `keyMask` (e.g., `sk-l...9876`), `kmsProvider`, `kmsKeyId`, and `keyVersion`.

---

## 3. Authentication, Sessions & Brute-Force Protection

- **Access Tokens:** Short-lived HMAC-SHA256 tokens (`ACCESS_TOKEN_TTL_SECONDS=900` default) carrying `sub`, `sid`, `iat`, `exp`, `jti`, sent via HTTP-only `nv_access` cookie (`SameSite=Lax`) or `Authorization: Bearer`.
- **Stateful Session Verification:** `authenticate` verifies both the token signature/expiry AND that the backing `Session` row in PostgreSQL is unrevoked (`revokedAt IS NULL`) and `User.isActive === true`. Logout and reuse revocation take effect immediately.
- **Refresh Token Rotation & Reuse Detection:**
  - Refresh tokens are 256-bit random values hashed with SHA-256 before persistence (`sessions.refresh_token_hash`).
  - `/api/v1/auth/refresh` atomically marks the old session `rotated` (`replacedBySessionId`) and issues a new session inside the same `familyId`.
  - Presenting an already-rotated or revoked refresh token triggers **reuse detection**: the entire `familyId` is revoked in PostgreSQL and an `auth.refresh_reuse_detected` audit log entry is emitted.
- **Brute-Force Protection:** `LoginBruteForceGuard` tracks failed login attempts by normalized email and client IP in Redis, locking login (`429 RATE_LIMITED`) for 15 minutes after 5 failed attempts.

---

## 4. Multi-Tenant RBAC & Database Invariants

- **Dual Tenancy Model:** Workspaces are strictly `PERSONAL` (`ownerUserId != null`, `organizationId == null`) or `ORGANIZATION` (`organizationId != null`, `ownerUserId == null`), enforced at the PostgreSQL layer via the `workspaces_tenancy_xor_chk` `CHECK` constraint.
- **Server-Side Authorization:** Every workspace and organization route runs `requireWorkspacePermission` or `requireOrganizationPermission`, resolving either personal ownership or active `OrganizationMembership` -> `Role` -> `Permission` keys (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).
- **Owner Safeguard:** Organizations cannot demote or suspend their sole remaining active `OWNER` (`409 CONFLICT`).

---

## 5. SSRF Defense (`packages/shared/src/security/ssrf.ts`)

- Enforces `https:` by default (with `http:` + loopback permitted **only** when explicitly opted in for local Ollama via `ALLOW_LOCAL_PROVIDER_URLS=true`).
- Rejects embedded URL credentials (`user:pass@host`) and non-HTTP(S) schemes.
- Resolves DNS via `dns.lookup(..., { all: true })` and blocks all private/reserved IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, etc.) and IPv6 (`::1`, `::`, `fe80::/10`, `fc00::/7`, `::ffff:0:0/96` IPv4-mapped, `64:ff9b::/96` NAT64, `2002::/16` 6to4, `2001:db8::/32`) ranges. **Cloud metadata `169.254.0.0/16` is always blocked regardless of local dev flags.**
- `safeFetchWithSsrf` pins the validated IP directly into `http`/`https` `lookup` (defeating TOCTOU DNS rebinding), disables automatic redirects in favor of per-hop revalidation, and enforces strict request timeouts and maximum response byte limits.

---

## 6. Security Assumptions & Phase 2+ Carry-Forwards

1. **Master Key Provisioning:** In development, `.env` holds a local hex key (`NEXVISION_MASTER_KEY`). Production deployments MUST inject `NEXVISION_MASTER_KEY` from a secrets manager or wire a cloud `KmsProvider` implementation before storing live customer credentials.
2. **TLS Termination:** `Secure` cookies activate automatically when `NODE_ENV=production`; production deployments must sit behind HTTPS TLS termination.
3. **Database TLS & Least Privilege:** Production `DATABASE_URL` and `REDIS_URL` should enforce TLS and password authentication.
