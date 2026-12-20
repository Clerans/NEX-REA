# NEXVISION AI — Phase 7 / Stage 4: Benchmark Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Suite:** `apps/api/src/integration/phase7-stage4-routing.integration.test.ts`  

## 1. Methodology & Workloads
Evaluated all 4 automatic routing modes (`COST_OPTIMIZED`, `BALANCED`, `QUALITY_FIRST`, `LOW_LATENCY`) across 5 identical representative workloads (`general_chat`, `code_gen`, `debugging`, `structured`, `reasoning`) against the 6 seeded catalog models (`gpt-4.1`, `gpt-4.1-mini`, `claude-sonnet-4-5`, `claude-haiku-4-5`, `gemini-2.5-flash`, `gemini-2.5-pro`) using `DEFAULT_PRICING_RECORDS` (`2026-12-v1`) and `expectedOutputTokens = 1024`.

## 2. Observed Benchmark Results
| Mode | Total Estimated Cost (pico-USD) | Total Estimated Cost (USD) | Policy Eval Time (ms) | Selected Models (5 workloads) |
|---|---|---|---|---|
| `COST_OPTIMIZED` | `3,080,850,000` | `$0.003081` | `1.13 ms` | `gemini-2.5-flash` (all 5) |
| `BALANCED` | `51,273,750,000` | `$0.051274` | `0.68 ms` | `gemini-2.5-pro` (all 5) |
| `QUALITY_FIRST` | `56,416,500,000` | `$0.056417` | `0.41 ms` | `gemini-2.5-pro` (4), `claude-sonnet-4-5` (`debugging`) |
| `LOW_LATENCY` | `76,977,000,000` | `$0.076977` | `18.05 ms` | `claude-sonnet-4-5` (all 5, cold-start tie-break) |

## 3. Limitations
- Benchmark costs are deterministic **estimates** derived from `DEFAULT_PRICING_RECORDS` (`2026-12-v1`) and `estimateContextTokens`; live external provider latency/TTFT requires real provider API calls (which remain opt-in in `real-providers.test.ts`).
- `COST_OPTIMIZED` reduces estimated cost by ~94.0% vs `BALANCED` on this workload set while still enforcing mandatory capability requirements (`tools`, `structuredOutput`, `reasoning`), though lower-tier models are not assumed to yield identical output quality on complex tasks.
