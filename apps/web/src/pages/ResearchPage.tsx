import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Globe, Search, ShieldCheck } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { BrowserSessionItem } from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";

export function ResearchPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [query, setQuery] = useState("");
  const [seedUrlsText, setSeedUrlsText] = useState("");
  const [maxPages, setMaxPages] = useState(3);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["research-sessions", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ sessions: BrowserSessionItem[] }>(
        `/api/v1/research?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const detailQuery = useQuery({
    queryKey: ["research-session", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => apiFetch<{ session: BrowserSessionItem }>(`/api/v1/research/${selectedId}`),
  });

  const runMutation = useMutation({
    mutationFn: () => {
      const seedUrls = seedUrlsText
        .split(/\r?\n|,/)
        .map((s) => s.trim())
        .filter(Boolean);
      return apiFetch<{ session: BrowserSessionItem }>("/api/v1/research", {
        method: "POST",
        body: {
          workspaceId: activeWorkspaceId,
          query,
          seedUrls,
          maxPages,
        },
      });
    },
    onSuccess: (data) => {
      setSelectedId(data.session.id);
      qc.invalidateQueries({ queryKey: ["research-sessions", activeWorkspaceId] });
      toast({ title: "Controlled browser research completed.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const sessions = sessionsQuery.data?.sessions ?? [];
  const activeSession = detailQuery.data?.session;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="border-b border-border pb-4">
        <h1 className="font-serif text-2xl font-semibold text-foreground">
          Controlled Browser Research
        </h1>
        <p className="text-sm text-muted">
          Isolated headless Chromium contexts with SSRF/DNS validation, blocked downloads, and untrusted-content escaping.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <h2 className="text-sm font-semibold text-foreground">New Research Session</h2>
            <Input
              placeholder="Research question..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Textarea
              rows={3}
              placeholder="Approved seed URLs (one per line, https://...)"
              value={seedUrlsText}
              onChange={(e) => setSeedUrlsText(e.target.value)}
            />
            <div className="flex items-center justify-between">
              <label className="text-xs text-muted">Max Pages</label>
              <Input
                type="number"
                min={1}
                max={10}
                value={maxPages}
                onChange={(e) => setMaxPages(Number(e.target.value) || 3)}
                className="h-8 w-20 text-xs"
              />
            </div>
            <Button
              className="w-full"
              disabled={!query.trim() || !seedUrlsText.trim() || runMutation.isPending}
              onClick={() => runMutation.mutate()}
            >
              <Search className="h-4 w-4" />
              {runMutation.isPending ? "Researching..." : "Run Research"}
            </Button>
          </section>

          <section className="rounded-xl border border-border bg-surface p-4">
            <h2 className="mb-3 text-sm font-semibold text-foreground">Sessions</h2>
            {sessions.length === 0 ? (
              <p className="text-xs text-muted">No research sessions yet.</p>
            ) : (
              <ul className="space-y-2">
                {sessions.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(s.id)}
                      className={`w-full rounded-lg border p-2.5 text-left text-xs ${
                        selectedId === s.id
                          ? "border-accent bg-accent/5"
                          : "border-border hover:bg-surface-muted/60"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="truncate font-medium text-foreground">{s.query}</span>
                        <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px]">
                          {s.status}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-muted">
                        {s.pagesVisited} page(s) · {new Date(s.createdAt).toLocaleString()}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="lg:col-span-7">
          {!activeSession ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border p-8 text-center">
              <Globe className="mb-2 h-8 w-8 text-muted" />
              <p className="text-sm font-medium text-foreground">
                Select or run a research session
              </p>
            </div>
          ) : (
            <div className="space-y-4 rounded-xl border border-border bg-surface p-5">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div>
                  <h2 className="text-base font-semibold text-foreground">{activeSession.query}</h2>
                  <p className="text-xs text-muted">
                    Status: {activeSession.status} · Pages visited: {activeSession.pagesVisited}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-600">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  SSRF Guarded
                </span>
              </div>

              {activeSession.errorMessage && (
                <p className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600">
                  {activeSession.errorMessage}
                </p>
              )}

              {activeSession.reportSummary && (
                <div className="rounded-lg bg-surface-muted/40 p-3">
                  <h3 className="mb-1 text-xs font-semibold text-foreground">Evidence Summary</h3>
                  <p className="whitespace-pre-wrap text-xs text-foreground">
                    {activeSession.reportSummary}
                  </p>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Retrieved Citations ({activeSession.sources?.length ?? 0})
                </h3>
                <ul className="space-y-2">
                  {(activeSession.sources ?? []).map((src) => (
                    <li key={src.id} className="rounded-lg border border-border p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">{src.title}</span>
                        <a
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-accent hover:underline"
                        >
                          Source <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      <p className="mt-1 text-[11px] text-muted">{src.url}</p>
                      <p className="mt-2 whitespace-pre-wrap text-foreground">{src.excerpt}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
