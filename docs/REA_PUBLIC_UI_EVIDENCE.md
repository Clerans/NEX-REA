# Public Claude Product & UI Pattern Investigation (REA MCP Evidence Log)

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Tooling Used:** `rea` MCP server (`rea-agents@7.1.0`, protocol `2026-07-28`, client `antigravity-client v1.0.0`)  
**Browser Engine:** Chromium `158.0.8127.108` (`capture_browser_scenario`, isolated temporary profile, process cleaned up after each run)  
**Compliance Scope:** Strictly unauthenticated, publicly accessible web pages. Zero private source code accessed, zero access controls or bot-verification gates bypassed, and zero proprietary assets copied.

---

## 1. Evidence Inventory

| Target URL | REA Parent Evidence ID | Summary View Evidence ID | Outcome / Completeness | Accessibility Snapshot SHA-256 |
|---|---|---|---|---|
| `https://claude.ai/` | `ev_79e6d1209b4dd9458d7cf91cae8e46552cd13658df483c266d569e4657073f8d` | `ev_c30c975b2a8af9b9f61fb19bed87d8d8aaf70a75165cb55af399c1a9a33faf38` | `complete` (Cloudflare verification gate observed; stopped immediately) | `13a8b39421defcff6e32ea4dabcb47ba6f84191a95ffd4f46af72ff4b5b993e6` (`680` bytes) |
| `https://claude.com/product/overview` | `ev_af09bb7a562ee969bebd0347364d26d701ed82473b2794d7da2cb85bbf0eae97` | `ev_898313ff1e3fe9a2bc736feb36916c7a0d0f8fc2107d703b51c81e67ab2f2bbf` | `incomplete` on `events` (132 network txns observed; 1 unfinished request when window ended); `accessibility` + `url` complete | `aa637e3f52d337abc6235b9ce43c61ad28f09597db289bfbdd847c577baab616` (`27,461` bytes) |
| `https://claude.com/features/artifacts` | `ev_f14f9e7c5aa7985ee47b9439e812fa464bc88db3aba691b63f907d3a661de698` | `ev_2e850dfd5daa9379206abb2c55d8d7f5cabc159e94fb6749588426273b35e143` | `complete` | `436f14220f790bacd001712d55bcab15ff7a84521b3f535ea48454afa3b8961d` (`21,350` bytes) |
| `https://claude.com/marketplace/connectors-plugins` | `ev_f763c2e0bd4dc86ca9aa173a64c6a54b84b77ce1659b8426fd4f9a2867af93ac` | `ev_5ba817e02f267d256c1238cf1699850bdecd15c4b5a6543069561f04d5fffdcb` | `complete` | `fb2c023c3a37a50190ad42879ee73926ccfd5669a8c6efbf19d3686eb3cdccd4` (`34,568` bytes) |

---

## 2. Observed Product Behavior & UI Patterns

### 2.1 Conversation, Tool Provenance & Control Patterns (`claude.com/product/overview`)
1. **Two-Step Conversation-to-Result Pattern:** Interactive product demos pair a **`1. The conversation`** tab with **`2. The result`** tab inside an artifact frame, reinforcing the split between natural-language steering and structured output.
2. **Inline Model & Effort Badges:** Conversations display explicit model + effort indicators (observed pattern: `Opus High`) alongside step-by-step reasoning/status summaries before final output.
3. **Inline Tool / Connector Attribution Chips:** Tool usage inside a response is surfaced as distinct, labeled steps with connector provenance (e.g., `Google Calendar` / `From Calendar`, `Slack` / `From Slack`) and active-session connector indicators (`... — in use in this session`).
4. **Human-in-the-Loop Permissions & Steering:** Public product documentation emphasizes explicit permission gates (`shows its plan and waits for your approval`), folder/tool allowlists (`work in the folders and tools you allow`), and mid-run redirection/cancellation (`Redirect or stop anytime`).
5. **Context Continuity Triad:** Persistent workspace continuity is organized into three explicit primitives:
   - **Memory** (cross-conversation context retention)
   - **Projects** (scoped instructions, context, and uploaded files)
   - **Instructions** (user-level global preferences across conversations)
6. **Extensibility Primitives:** Clear separation between **Skills** (reusable task instructions), **Plugins** (packaged bundles), and **Connectors / MCPs** (hosted remote MCP servers and local desktop extensions).

### 2.2 Side-by-Side Artifacts Workspace Pattern (`claude.com/features/artifacts`)
1. **Split-Pane Canvas:** Artifacts open *beside* the conversation rather than inline-only, enabling users to iterate via chat or edit directly.
2. **Typed Artifact Catalog:** Distinct visual/functional artifact categories (`Custom tools`, `Docs`, `Data`, `Design`, `Slides`, `Sheets`, `Whiteboards`, `Motion`), all supporting iterative refinement, persistent library browsing (`Artifacts` tab), and multi-format export (`HTML`, `PDF`, `CSV`, `MP4`, etc.).
3. **Visibility & Org Governance:** Artifacts are private to the creator by default, with explicit sharing controls and organization-level admin toggles (important for multi-tenant enterprise workspaces and ZDR/compliance modes).

### 2.3 Connectors & MCP Directory UX (`claude.com/marketplace/connectors-plugins`)
1. **Faceted Discovery:** Filter sidebar (`Category` checkboxes + `Type`), instant `Search connectors` box, `Sort` dropdown (`Recommended`, `Most popular`, `Trending`, `Newest`, `A–Z`), and verified badges.
2. **Remote & Local MCP Support:** Listings explicitly support both hosted remote Streamable HTTP MCP endpoints (e.g., `https://mcp.context7.com/mcp`) and local connectors, with single-action "Add in Workspace" flows and prompt-on-auth handoffs.

### 2.4 Public Network & Asset Separation (`claude.com/product/overview` Network Summary)
- Across 132 observed HTTP transactions on `claude.com/product/overview`:
  - Origins observed: `https://claude.com` (75), `https://assets.claude.com` (52), `https://assets.claude.ai` (3), `https://a.claude.com` (1), `https://fonts.googleapis.com` (1).
  - Demonstrates clean separation between marketing/app origin and static asset CDN origins.

---

## 3. Limitations & Unknowns

1. **Authenticated App (`claude.ai`) Gated by Cloudflare:** Navigating to `https://claude.ai/` presented `"Performing security verification"` (Cloudflare Ray ID `a67e6700be17867f`). Per security and anti-bypass policy, inspection stopped immediately; **live authenticated workspace DOM, streaming SSE wire formats, and internal `claude.ai` client state remain unobserved**.
2. **Controlled Replay Scope:** REA's `capture_browser_scenario` records one isolated unauthenticated Chromium session (`1280x720`, `en-US`, light mode, reduced motion, blocked service workers). Dynamic JS state inside interactive demos that requires user login or multi-click flows was not exercised beyond initial render.
3. **Network Body Exclusion:** `network_content` (`request_body`, `response_body`, `header_values`) was kept `false`; only transaction counts, origins, resource types, and status classes were captured.

---

## 4. Architectural Translation to NEXVISION AI (Clean-Room Design Decisions)

Based on the verified public patterns above, NEXVISION AI will implement these **independent, original** design choices:
- **Split-Pane Workspace Shell:** Collapsible left sidebar (Conversations, Projects, Memory, Artifacts Library, Settings/MCP) + Center Thread (branching messages, collapsible thinking steps, inline tool-call provenance chips) + Right Resizable Artifact Drawer (Code, Markdown, SVG, Mermaid, sandboxed HTML/React preview with version selector & export).
- **Explicit Model & Effort/Routing Selector:** Provider-agnostic selector showing `provider:model` (OpenAI, Anthropic, Gemini, OpenRouter, Ollama), reasoning/effort toggle where supported, and live cost/token telemetry.
- **Permission-First Tool & MCP UI:** Interactive approval cards in the chat stream for `ASK`-policy tools, connector/MCP directory UI supporting both `stdio` and Streamable HTTP transports, and workspace admin policy overrides.
