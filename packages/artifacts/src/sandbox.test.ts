import { describe, expect, it } from "vitest";
import {
  buildSandboxCsp,
  buildSandboxedPreviewHtml,
  extractArtifactsFromMarkdown,
  SANDBOX_IFRAME_FLAGS,
  sanitizeUntrustedMarkup,
} from "./index.js";

describe("@nexvision/artifacts security and parser", () => {
  it("extracts explicit nvArtifact tags and rich fenced code blocks", () => {
    const markdown = [
      "Here is a dashboard:",
      `<nvArtifact id="dash-1" type="react" title="Counter Widget">export default function App() { return <button>Hi</button>; }</nvArtifact>`,
      "And SVG diagram:",
      "```svg title=\"Diagram\"\n<svg viewBox=\"0 0 10 10\"><circle cx=\"5\" cy=\"5\" r=\"4\" /></svg>\n```",
    ].join("\n\n");

    const extracted = extractArtifactsFromMarkdown(markdown);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]?.kind).toBe("REACT");
    expect(extracted[0]?.title).toBe("Counter Widget");
    expect(extracted[1]?.kind).toBe("HTML");
    expect(extracted[1]?.language).toBe("svg");
  });

  it("enforces strict sandbox flags without allow-same-origin and strict CSP blocking network", () => {
    expect(SANDBOX_IFRAME_FLAGS).toBe("allow-scripts");
    expect(SANDBOX_IFRAME_FLAGS).not.toContain("allow-same-origin");
    expect(SANDBOX_IFRAME_FLAGS).not.toContain("allow-top-navigation");

    const scriptCsp = buildSandboxCsp(true);
    expect(scriptCsp).toContain("connect-src 'none'");
    expect(scriptCsp).toContain("frame-src 'none'");
    expect(scriptCsp).toContain("object-src 'none'");
    expect(scriptCsp).toContain("form-action 'none'");

    const staticCsp = buildSandboxCsp(false);
    expect(staticCsp).toContain("script-src 'none'");
  });

  it("strips dangerous scripts, handlers, and javascript URLs from untrusted SVG/Markdown", () => {
    const dirty = `<svg onload="alert(1)"><script>fetch('https://evil.test')</script><a href="javascript:alert(2)">click</a></svg>`;
    const clean = sanitizeUntrustedMarkup(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onload=");
    expect(clean).not.toContain("javascript:");
  });

  it("compiles React TSX/JSX artifacts offline inside sandboxed HTML without external CDNs", () => {
    const result = buildSandboxedPreviewHtml({
      kind: "REACT",
      title: "Counter",
      content: `import { useState } from "react";
export default function App() {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 1)}>Count {n}</button>;
}`,
    });

    expect(result.sandboxFlags).toBe("allow-scripts");
    expect(result.allowsScripts).toBe(true);
    expect(result.html).toContain('http-equiv="Content-Security-Policy"');
    expect(result.html).toContain("connect-src &#39;none&#39;");
    expect(result.html).toContain("React.createElement");
    expect(result.html).not.toContain("unpkg.com");
  });

  it("escapes code and formats structured JSON/CSV safely with scripts disabled", () => {
    const mdResult = buildSandboxedPreviewHtml({
      kind: "MARKDOWN",
      title: "Notes",
      content: "# Hello\n<script>alert(1)</script>",
    });
    expect(mdResult.allowsScripts).toBe(false);
    expect(mdResult.html).toContain("script-src &#39;none&#39;");
    expect(mdResult.html).not.toContain("<script>alert(1)</script>");

    const csvResult = buildSandboxedPreviewHtml({
      kind: "DATA",
      title: "Metrics",
      language: "csv",
      content: "model,tokens\ngpt-5,100",
    });
    expect(csvResult.html).toContain("<table>");
    expect(csvResult.html).toContain("<td>gpt-5</td>");
  });

  it("enforces source byte caps, injects watchdog heartbeat, strips meta refresh, and guards React render loops", () => {
    const huge = "a".repeat(600 * 1024);
    expect(() =>
      buildSandboxedPreviewHtml({ kind: "HTML", title: "Too Large", content: huge }),
    ).toThrow(/exceeds maximum allowed size/i);

    const htmlRes = buildSandboxedPreviewHtml({
      kind: "HTML",
      title: "Meta Guard",
      content: `<meta http-equiv="refresh" content="0;url=https://evil.test"><p>Safe</p>`,
      instanceId: "sbx-test-1",
    });
    expect(htmlRes.html).not.toContain('http-equiv="refresh"');
    expect(htmlRes.html).toContain("sbx-test-1");
    expect(htmlRes.html).toContain("nexvision-sandbox");

    const reactRes = buildSandboxedPreviewHtml({
      kind: "REACT",
      title: "Render Guard",
      content: `export default function App() { return <div>Safe</div>; }`,
    });
    expect(reactRes.html).toContain("MAX_RENDERS_PER_WINDOW");
  });
});
