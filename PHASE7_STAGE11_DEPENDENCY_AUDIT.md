# PHASE 7 / STAGE 11 — Final Dependency & Security Audit (Stage 11L)

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Audit Summary

- **`npm audit --omit=dev`:** `0` critical, `3` high, `0` moderate, `0` low (`3` total).
  - Unresolved high finding: `GHSA-7589-6fvf-x4pw` (`effect@3.20.0 <= 3.22.0` ReDoS in `Schema.TemplateLiteral`, transitive via `prisma@7.10.1` -> `@prisma/config`).
  - **Production Exposure & Risk Decision:** Not reachable from Express HTTP runtime or untrusted user input; accepted residual risk (owner: Platform Engineering) until upstream `@prisma/config` updates `effect`.
- **SBOM:** `docs/sbom.cdx.json` (CycloneDX `1.5`, `591` production components).
- **Secret Scan:** Zero AWS/private-key patterns found across `apps/`, `packages/`, `docs/`, and `.github/`.
