// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { SseFrameParser } from "./lib/sse";
import { ThemeProvider } from "./lib/theme";
import { ToastProvider } from "./lib/toast";
import { AuthProvider } from "./lib/auth";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";
import { ModelSelector } from "./components/ModelSelector";
import { ArtifactWorkspace } from "./components/ArtifactWorkspace";
import { MarkdownRenderer } from "./components/MarkdownRenderer";
import type { ArtifactItem, ArtifactVersionItem, ModelCatalogItem } from "./lib/types";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

const renderWithProviders = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Mock initial /auth/me to return 401 cleanly without network error
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "No session" } }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    }),
  );
  return render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter>{ui}</MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
};

describe("NEXVISION AI Frontend Phase 3", () => {
  it("parses chunked SSE frames, orders sequences, and deduplicates replayed Last-Event-ID events", () => {
    const parser = new SseFrameParser(2);
    const part1 = parser.push("id: 2\nevent: message.delta\ndata: {\"text\":\"dup\"}\n\nid: 3\nevent: mess");
    expect(part1).toHaveLength(0); // id 2 deduplicated, id 3 incomplete

    const part2 = parser.push('age.delta\ndata: {"text":"hello"}\n\n');
    expect(part2).toHaveLength(1);
    expect(part2[0]).toEqual({
      seq: 3,
      event: "message.delta",
      payload: { text: "hello" },
    });
    expect(parser.lastSequence).toBe(3);
  });

  it("validates login and registration forms client-side using Zod", async () => {
    renderWithProviders(<RegisterPage />);
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText(/Work or personal email/i), {
      target: { value: "ada@nexvision.ai" },
    });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: /Create account/i }));

    await waitFor(() => {
      expect(screen.getByText(/at least 12 characters/i)).toBeInTheDocument();
    });

    cleanup();
    renderWithProviders(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: /Sign in/i }));
    await waitFor(() => {
      expect(screen.getByText(/valid email/i)).toBeInTheDocument();
    });
  });

  it("reflects real backend availability & org blocks inside ModelSelector", () => {
    const models: ModelCatalogItem[] = [
      {
        provider: "openai",
        modelId: "gpt-4o",
        displayName: "GPT-4o",
        capabilities: { streaming: true, tools: true, vision: true, reasoning: false, jsonMode: true, maxContextTokens: 128000 },
        privacyClass: "direct_cloud",
        pricingMicros: { inputPer1MTokensMicros: 2500000, outputPer1MTokensMicros: 10000000 },
        configuredInWorkspace: true,
        providerHealthy: true,
        modelHealthy: true,
        blockedByOrg: false,
      },
      {
        provider: "anthropic",
        modelId: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        capabilities: { streaming: true, tools: true, vision: true, reasoning: true, jsonMode: true, maxContextTokens: 200000 },
        privacyClass: "direct_cloud",
        pricingMicros: { inputPer1MTokensMicros: 3000000, outputPer1MTokensMicros: 15000000 },
        configuredInWorkspace: false,
        providerHealthy: true,
        modelHealthy: true,
        blockedByOrg: false,
      },
    ];

    const onChange = vi.fn();
    render(
      <MemoryRouter>
        <ModelSelector
          models={models}
          value={{ mode: "manual", provider: "openai", model: "gpt-4o", strategy: "balanced" }}
          onChange={onChange}
        />
      </MemoryRouter>,
    );

    const select = screen.getByLabelText("Select model") as HTMLSelectElement;
    expect(select.options[0]?.disabled).toBe(false);
    expect(select.options[1]?.disabled).toBe(true);
    expect(select.options[1]?.textContent).toContain("[Key Needed]");

    // Switching to Auto invokes onChange with mode: "auto" and displays ready count when in auto mode
    fireEvent.click(screen.getByRole("button", { name: /^Auto$/i }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ mode: "auto" }));

    cleanup();
    render(
      <MemoryRouter>
        <ModelSelector
          models={models}
          value={{ mode: "auto", strategy: "balanced" }}
          onChange={onChange}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/1 ready model/i)).toBeInTheDocument();
  });

  it("renders ArtifactWorkspace preview inside strictly isolated sandboxed iframe without allow-same-origin", () => {
    const artifact: ArtifactItem = {
      id: "art-1",
      workspaceId: "ws-1",
      projectId: null,
      conversationId: "conv-1",
      messageId: null,
      kind: "HTML",
      title: "Untrusted Preview",
      language: "html",
      latestVersionNumber: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const versions: ArtifactVersionItem[] = [
      {
        id: "ver-1",
        artifactId: "art-1",
        versionNumber: 1,
        content: `<h1>Preview</h1><script>fetch('https://evil.example')</script>`,
        language: "html",
        changeSummary: "Initial",
        createdAt: new Date().toISOString(),
      },
    ];

    render(
      <ArtifactWorkspace
        artifact={artifact}
        versions={versions}
        onClose={() => {}}
      />,
    );

    const iframe = screen.getByTestId("artifact-sandbox-frame") as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe.getAttribute("srcdoc")).toContain("connect-src &#39;none&#39;");
  });

  it("extracts nvArtifact tags cleanly in MarkdownRenderer without executing raw script tags", () => {
    const onOpenArtifact = vi.fn();
    const { container } = render(
      <MarkdownRenderer
        content={`Hello <script>window.__xss=true</script>\n\n<nvArtifact type="react" title="Demo Widget">export default function App(){ return <p>Hi</p>; }</nvArtifact>`}
        onOpenArtifact={onOpenArtifact}
      />,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText("Demo Widget")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Open preview/i }));
    expect(onOpenArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "REACT", title: "Demo Widget" }),
    );
  });

  it("terminates unresponsive artifact iframe via parent watchdog and rejects oversized sources", () => {
    vi.useFakeTimers();
    const baseArtifact: ArtifactItem = {
      id: "art-watchdog-1",
      workspaceId: "ws-1",
      projectId: null,
      conversationId: "conv-1",
      messageId: null,
      kind: "HTML",
      title: "Watchdog Probe",
      language: "html",
      latestVersionNumber: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const versions: ArtifactVersionItem[] = [
      {
        id: "ver-w1",
        artifactId: "art-watchdog-1",
        versionNumber: 1,
        content: `<p>Running</p>`,
        language: "html",
        changeSummary: "Initial",
        createdAt: new Date().toISOString(),
      },
    ];

    render(<ArtifactWorkspace artifact={baseArtifact} versions={versions} onClose={() => {}} />);
    expect(screen.getByTestId("artifact-sandbox-frame")).toBeInTheDocument();

    // Advance past SANDBOX_WATCHDOG_TIMEOUT_MS (4500ms) with no heartbeat arrived in jsdom
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByTestId("sandbox-terminated-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("artifact-sandbox-frame")).toBeNull();

    // Clicking Recreate Sandbox restores the sandboxed frame cleanly
    fireEvent.click(screen.getByRole("button", { name: /Recreate Sandbox/i }));
    expect(screen.getByTestId("artifact-sandbox-frame")).toBeInTheDocument();

    cleanup();
    // Oversized artifact (> 512 KB) is rejected safely without rendering an iframe
    render(
      <ArtifactWorkspace
        artifact={baseArtifact}
        versions={[{ ...versions[0]!, content: "x".repeat(600 * 1024) }]}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId("artifact-sandbox-frame")).toBeNull();
    expect(screen.getByText(/exceeds maximum allowed size/i)).toBeInTheDocument();
  });
});
