import { Suspense, lazy, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ArtifactKind } from "@nexvision/artifacts";
import { Boxes, Plus, Trash2 } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { ArtifactDetailResponse, ArtifactItem } from "@/lib/types";
import { RouteLoadingFallback } from "@/components/ErrorBoundary";
import { Badge, Card } from "@/components/ui/Badge";

const ArtifactWorkspace = lazy(() =>
  import("@/components/ArtifactWorkspace").then((m) => ({ default: m.ArtifactWorkspace })),
);
import { Button } from "@/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Input";

export function ArtifactsLibraryPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openCreate, setOpenCreate] = useState(false);

  const [kind, setKind] = useState<ArtifactKind>("HTML");
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState("html");
  const [content, setContent] = useState(
    `<div style="font-family:sans-serif;padding:24px">\n  <h2>NEXVISION Artifact</h2>\n  <p>Sandboxed null-origin preview.</p>\n</div>`,
  );

  const listQuery = useQuery({
    queryKey: ["artifacts", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ artifacts: ArtifactItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/artifacts`),
  });

  const detailQuery = useQuery({
    queryKey: ["artifact-detail", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => apiFetch<ArtifactDetailResponse>(`/api/v1/artifacts/${selectedId}`),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch<ArtifactDetailResponse>(`/api/v1/workspaces/${activeWorkspaceId}/artifacts`, {
        method: "POST",
        body: { kind, title, content, language: language || undefined },
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["artifacts", activeWorkspaceId] });
      setSelectedId(res.artifact.id);
      setOpenCreate(false);
      setTitle("");
      toast({ title: `Created artifact "${res.artifact.title}"`, variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Artifact validation failed",
        description: err instanceof ApiError ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const saveVersionMutation = useMutation({
    mutationFn: (input: { artifactId: string; content: string; changeSummary: string }) =>
      apiFetch<ArtifactDetailResponse>(`/api/v1/artifacts/${input.artifactId}/versions`, {
        method: "POST",
        body: { content: input.content, changeSummary: input.changeSummary },
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(["artifact-detail", res.artifact.id], res);
      void queryClient.invalidateQueries({ queryKey: ["artifacts", activeWorkspaceId] });
      toast({ title: `Saved version v${res.artifact.latestVersionNumber}`, variant: "success" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/artifacts/${id}`, { method: "DELETE" }),
    onSuccess: (_res, deletedId) => {
      if (selectedId === deletedId) setSelectedId(null);
      void queryClient.invalidateQueries({ queryKey: ["artifacts", activeWorkspaceId] });
      toast({ title: "Artifact deleted", variant: "info" });
    },
  });

  const artifacts = listQuery.data?.artifacts ?? [];
  const activeDetail = detailQuery.data;

  return (
    <div className="flex h-full overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 py-6 lg:px-8">
        <div className="mx-auto max-w-4xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
                Artifacts &amp; Sandboxed Previews
              </h1>
              <p className="mt-1 text-sm text-muted">
                HTML, React, Markdown, Code, and Structured Data rendered in an isolated null-origin CSP sandbox.
              </p>
            </div>

            <Dialog open={openCreate} onOpenChange={setOpenCreate}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="h-4 w-4" />
                  New Artifact
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-xl">
                <DialogHeader>
                  <DialogTitle>Create Sandbox Artifact</DialogTitle>
                  <DialogDescription>
                    Executed with strict CSP (`connect-src &apos;none&apos;`, no cookies, isolated origin).
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Type</label>
                      <select
                        value={kind}
                        onChange={(e) => {
                          const next = e.target.value as ArtifactKind;
                          setKind(next);
                          setLanguage(
                            next === "REACT"
                              ? "tsx"
                              : next === "HTML"
                                ? "html"
                                : next === "MARKDOWN"
                                  ? "md"
                                  : next === "DATA"
                                    ? "json"
                                    : "ts",
                          );
                        }}
                        className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
                      >
                        <option value="HTML">HTML / SVG</option>
                        <option value="REACT">React Component (TSX/JSX)</option>
                        <option value="MARKDOWN">Markdown Document</option>
                        <option value="CODE">Source Code</option>
                        <option value="DATA">Structured Data (JSON/CSV)</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Language</label>
                      <Input value={language} onChange={(e) => setLanguage(e.target.value)} />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Title</label>
                    <Input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Interactive Latency Chart"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Content</label>
                    <Textarea
                      rows={8}
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={() => setOpenCreate(false)}>
                      Cancel
                    </Button>
                    <Button
                      disabled={!title.trim() || !content.trim() || createMutation.isPending}
                      onClick={() => createMutation.mutate()}
                    >
                      {createMutation.isPending ? "Creating..." : "Create & Preview"}
                    </Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </div>

          {artifacts.length === 0 ? (
            <Card className="flex flex-col items-center justify-center py-12 text-center">
              <Boxes className="mb-3 h-8 w-8 text-accent" />
              <p className="text-sm font-medium text-foreground">No workspace artifacts yet</p>
              <p className="mt-1 text-xs text-muted">
                Generate code/HTML in Chat or create an artifact here to inspect and version it.
              </p>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {artifacts.map((art) => (
                <Card
                  key={art.id}
                  onClick={() => setSelectedId(art.id)}
                  className={`cursor-pointer transition-colors ${
                    selectedId === art.id ? "border-accent bg-accent/5" : "hover:border-accent/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="truncate text-sm font-semibold text-foreground">{art.title}</h2>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Badge variant="accent">{art.kind}</Badge>
                        <Badge>v{art.latestVersionNumber}</Badge>
                        {art.language && <Badge>{art.language}</Badge>}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete ${art.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMutation.mutate(art.id);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted hover:text-destructive" />
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>

      {selectedId && activeDetail && (
        <div className="fixed inset-0 z-40 lg:static lg:z-auto lg:w-[48%] lg:max-w-[660px] lg:min-w-[400px]">
          <Suspense fallback={<RouteLoadingFallback label="Loading artifact sandbox..." />}>
            <ArtifactWorkspace
              artifact={activeDetail.artifact}
              versions={activeDetail.versions}
              isSaving={saveVersionMutation.isPending}
              onSaveVersion={async (input) => {
                await saveVersionMutation.mutateAsync(input);
              }}
              onClose={() => setSelectedId(null)}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
