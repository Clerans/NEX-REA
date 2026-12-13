# NEXVISION AI — Phase 4 Frontend Performance Report

**Date:** 2026-12-13  
**Workspace:** `apps/web` (Vite 8.4.2, React 19, TypeScript)  
**Stage:** Phase 4 / Workstream E — Frontend Performance & Code Splitting

---

## 1. Summary of Changes

1. **Route-Level Code Splitting (`apps/web/src/App.tsx`)**
   - Converted all 9 page routes (`LoginPage`, `RegisterPage`, `ChatWorkspacePage`, `ProjectsPage`, `ProjectDetailPage`, `ArtifactsLibraryPage`, `ModelHubPage`, `UsagePage`, `AccountSettingsPage`) to `React.lazy(...)`.
   - Wrapped routes in `<ErrorBoundary>` (`apps/web/src/components/ErrorBoundary.tsx`) and `<Suspense fallback={<RouteLoadingFallback />}>`.
2. **Heavy Component & Package Lazy Loading**
   - Converted `ArtifactWorkspace` (which imports the client-side `sucrase` TSX compiler and sandbox engine from `@nexvision/artifacts`) to lazy imports in both `ChatWorkspacePage.tsx` and `ArtifactsLibraryPage.tsx`.
   - Converted `MarkdownRenderer` (`react-markdown`, `remark-gfm`) in `ChatWorkspacePage.tsx` to `React.lazy(...)` with plain-text streaming fallback during initial chunk load.
   - Removed runtime dependency on `@nexvision/artifacts` from `MarkdownRenderer.tsx` (kept `import type { ArtifactKind }` + local lightweight kind normalizer) so Markdown rendering never drags `sucrase` into its chunk.
   - Replaced static `extractArtifactsFromMarkdown` import in `ChatWorkspacePage.tsx` with conditional dynamic `import("@nexvision/artifacts")` triggered only on `message.done` when `<nvArtifact` or fenced code blocks are detected.
3. **Rolldown Manual Vendor Chunking (`apps/web/vite.config.ts`)**
   - Split vendor dependencies cleanly into cacheable long-lived chunks: `react-vendor`, `motion-vendor`, `markdown-vendor`, and `artifact-sandbox`.

---

## 2. Measured Bundle Sizes (Before vs. After)

Measured directly via `npm run build --workspace=@nexvision/web` (`tsc -b && vite build`):

### Baseline (Stage 0, Before Stage 5)
| Asset | Raw Size | Gzip Size |
|---|---:|---:|
| `dist/assets/index-g2DpF1i0.js` (monolithic JS bundle) | `1,148.23 kB` | `336.92 kB` |
| `dist/assets/index-ChyFeEgL.css` | `34.89 kB` | `6.75 kB` |

### Post-Optimization (Stage 5)
| Asset | Role | Raw Size | Gzip Size |
|---|---|---:|---:|
| `dist/assets/index-Cn1bXAzb.js` | Application entry shell | `64.03 kB` | `19.78 kB` |
| `dist/assets/react-vendor-DyPoMYvJ.js` | React 19, React DOM, React Router | `249.62 kB` | `79.35 kB` |
| `dist/assets/artifact-sandbox-kcntLhyR.js` | Lazy `sucrase` + `@nexvision/artifacts` | `213.49 kB` | `50.89 kB` |
| `dist/assets/markdown-vendor-kVl8ceRy.js` | `react-markdown`, `remark-gfm`, unified/mdast/hast | `172.54 kB` | `52.05 kB` |
| `dist/assets/motion-vendor-CBDgdH7d.js` | Framer Motion | `147.97 kB` | `51.51 kB` |
| `dist/assets/schemas-DWqHxWtG.js` | Zod + `@nexvision/shared` schemas | `118.11 kB` | `36.04 kB` |
| `dist/assets/Dialog-Cft4lc6E.js` | Shared Radix Dialog chunk | `52.54 kB` | `15.39 kB` |
| `dist/assets/createLucideIcon-RJyN4jbW.js` | Lucide icon runtime | `33.00 kB` | `10.81 kB` |
| `dist/assets/ChatWorkspacePage-1PvXyY8a.js` | Lazy chat route | `31.58 kB` | `9.92 kB` |
| `dist/assets/ProjectDetailPage-DRfxuCRu.js` | Lazy project/documents/memory route | `20.07 kB` | `5.55 kB` |
| `dist/assets/ModelHubPage-CYLDAUuc.js` | Lazy Model Hub route | `11.18 kB` | `3.34 kB` |
| `dist/assets/ArtifactWorkspace-asIOXwAb.js` | Lazy artifact viewer/editor wrapper | `9.70 kB` | `3.54 kB` |
| `dist/assets/ArtifactsLibraryPage-DSsIM9KC.js` | Lazy artifacts library route | `7.18 kB` | `2.75 kB` |
| `dist/assets/AccountSettingsPage-NTe-XuwA.js` | Lazy account settings route | `6.59 kB` | `2.24 kB` |
| `dist/assets/MarkdownRenderer-kDHfW-kG.js` | Lazy Markdown component | `6.46 kB` | `2.46 kB` |
| `dist/assets/ProjectsPage-CRpO0Pbe.js` | Lazy projects list route | `5.54 kB` | `2.11 kB` |
| `dist/assets/UsagePage-CP8NxvX_.js` | Lazy usage analytics route | `4.96 kB` | `1.55 kB` |
| `dist/assets/RegisterPage-CA2duh_n.js` | Lazy registration route | `4.40 kB` | `1.63 kB` |
| `dist/assets/LoginPage-C-fH1ML1.js` | Lazy login route | `3.48 kB` | `1.39 kB` |
| `dist/assets/index-B06Xkkae.css` | Stylesheet | `35.46 kB` | `6.83 kB` |

---

## 3. Initial HTML Critical Path Analysis

From `apps/web/dist/index.html`, initial document boot preloads only:
- `index-Cn1bXAzb.js` (`64.03 kB` / `19.78 kB` gzip)
- `rolldown-runtime-BLXQ4ufn.js` (`0.77 kB` / `0.44 kB` gzip)
- `react-vendor-DyPoMYvJ.js` (`249.62 kB` / `79.35 kB` gzip)
- `motion-vendor-CBDgdH7d.js` (`147.97 kB` / `51.51 kB` gzip)
- `markdown-vendor-kVl8ceRy.js` (`172.54 kB` / `52.05 kB` gzip)
- `createLucideIcon-RJyN4jbW.js` (`33.00 kB` / `10.81 kB` gzip)

**Observed improvements:**
- Entry application script dropped from **`1,148.23 kB` (`336.92 kB` gzip)** to **`64.03 kB` (`19.78 kB` gzip)** (**-94.4% raw / -94.1% gzip**).
- Largest single chunk dropped from **`1,148.23 kB`** to **`249.62 kB`** (`react-vendor`), eliminating Vite's >500 kB chunk size warning completely.
- `artifact-sandbox` (`213.49 kB`), `schemas` (`118.11 kB`), `Dialog` (`52.54 kB`), `ArtifactWorkspace` (`9.70 kB`), `MarkdownRenderer` (`6.46 kB`), and all 9 route pages (`3.48 kB`–`31.58 kB`) are excluded from initial `<link rel="modulepreload">` tags and fetched on demand.
- *Residual observation:* Rolldown hoisted `markdown-vendor` as a modulepreload link due to shared transitive ES module references; if further reduction on `/login` first-paint is desired, lazy-loading Framer Motion (`LazyMotion`) and isolating `markdown-vendor` from shared utilities can trim an additional ~`320 kB` raw off initial preloads.

---

## 4. Verification

- `npm run build --workspace=@nexvision/web`: **Passed** (`✓ built in 2.04s`, 3225 modules transformed)
- `npm run typecheck`: **Passed** (all 10 workspace packages)
- `npx vitest run apps/web`: **Passed** (`1` test file, `6/6` tests passed)
