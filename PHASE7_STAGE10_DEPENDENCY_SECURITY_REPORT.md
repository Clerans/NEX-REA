# PHASE 7 / STAGE 10 — Dependency & Supply-Chain Security Report (Stage 10B)

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**SBOM Artifact:** `docs/sbom.cdx.json` (CycloneDX `1.5`, `591` production components)  

## 1. Production Vulnerability Triage (`npm audit --omit=dev`)

`npm audit --omit=dev` reported **0 critical, 3 high, 0 moderate, 0 low** vulnerabilities, all stemming from a single transitive dependency chain:

| Package | Installed | Affected Range | Direct / Transitive | Advisory | Severity | Exploitability & Exposure | Remediation / Decision |
|---|---|---|---|---|---|---|---|
| `effect` | `3.20.0` | `<=3.22.0` | Transitive (`prisma` -> `@prisma/config` -> `effect`) | `GHSA-7589-6fvf-x4pw` (*Effect: ReDoS in Schema.TemplateLiteral compiled regex*) | High | **Not reachable in production HTTP runtime.** `effect` is pulled in by Prisma CLI/config tooling, not Express request handlers, and no untrusted user input is passed to `effect`'s `Schema.TemplateLiteral`. | **Accepted residual risk (deferred).** `npm audit fix --force` proposes downgrading `prisma` `7.10.1` -> `6.12.0` (breaking `@prisma/adapter-pg` and Prisma 7 runtime). Monitor `@prisma/config` for upstream `effect` bump. |
| `@prisma/config` | `7.10.1` | `>=6.13.0-dev.1` | Transitive (`prisma` -> `@prisma/config`) | via `effect` (`GHSA-7589-6fvf-x4pw`) | High | Build/migration CLI dependency only. | Covered by `effect` triage above. |
| `prisma` | `7.10.1` | `>=6.13.0-dev.1` | Direct (`devDependencies` + `@prisma/client` peer) | via `@prisma/config` -> `effect` | High | Migration/generate CLI only. | Covered by `effect` triage above. |

## 2. Lockfile & SBOM Provenance

- `package-lock.json` is committed and used via `npm ci` in Dockerfiles and GitHub Actions CI.
- `docs/sbom.cdx.json` provides a CycloneDX 1.5 inventory of all `591` production dependencies from `package-lock.json`.
