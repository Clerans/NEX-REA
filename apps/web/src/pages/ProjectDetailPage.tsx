import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  Brain,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  UploadCloud,
  UserPlus,
  XCircle,
} from "lucide-react";
import { apiFetch, apiUploadDocument, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type {
  ConversationItem,
  ModelCatalogItem,
  ProjectDocumentItem,
  ProjectItem,
  ProviderSlug,
} from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Input";

interface ProjectDetailResponse {
  readonly project: ProjectItem;
  readonly access: {
    readonly canRead: boolean;
    readonly canWrite: boolean;
    readonly canDelete: boolean;
  };
  readonly documents: readonly ProjectDocumentItem[];
  readonly conversations: readonly ConversationItem[];
  readonly members: ReadonlyArray<{
    readonly id: string;
    readonly role: "OWNER" | "EDITOR" | "VIEWER";
    readonly user: { readonly id: string; readonly email: string; readonly displayName: string };
  }>;
  readonly activity: ReadonlyArray<{
    readonly id: string;
    readonly action: string;
    readonly createdAt: string;
  }>;
}

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, activeWorkspace } = useAuth();
  const { toast } = useToast();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [preferredPair, setPreferredPair] = useState("");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [docSearchQuery, setDocSearchQuery] = useState("");
  const [citations, setCitations] = useState<
    ReadonlyArray<{
      documentId?: string;
      filename: string;
      chunkIndex: number;
      pageNumber?: number | null;
      sectionTitle?: string | null;
      content: string;
      score: number;
    }>
  >([]);
  const [viewingDocumentId, setViewingDocumentId] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"OWNER" | "EDITOR" | "VIEWER">("EDITOR");
  const [memTitle, setMemTitle] = useState("");
  const [memContent, setMemContent] = useState("");
  const [memType, setMemType] = useState<
    "USER_FACT" | "PROJECT_INSTRUCTION" | "DOCUMENT_KNOWLEDGE" | "CONVERSATION_SUMMARY" | "PROJECT_PREFERENCE"
  >("USER_FACT");

  const memoriesQuery = useQuery({
    queryKey: ["project-memories", projectId],
    enabled: Boolean(projectId),
    queryFn: () =>
      apiFetch<{
        memories: ReadonlyArray<{
          id: string;
          memoryType: string;
          status: string;
          title: string;
          content: string;
          sourceRef: string | null;
          version: number;
          updatedAt: string;
        }>;
      }>(`/api/v1/projects/${projectId}/memories`),
  });

  const detailQuery = useQuery({
    queryKey: ["project", projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiFetch<ProjectDetailResponse>(`/api/v1/projects/${projectId}`),
    refetchInterval: (query) => {
      const docs = query.state.data?.documents ?? [];
      const hasInFlight = docs.some(
        (d) =>
          d.status === "PENDING" ||
          d.status === "UPLOADED" ||
          d.status === "QUEUED" ||
          d.status === "PROCESSING" ||
          d.status === "INDEXING",
      );
      return hasInFlight ? 1000 : false;
    },
  });

  const viewDocQuery = useQuery({
    queryKey: ["document-detail", viewingDocumentId],
    enabled: Boolean(viewingDocumentId),
    queryFn: () =>
      apiFetch<{
        document: ProjectDocumentItem & { extractedText: string | null };
        chunks: ReadonlyArray<{
          id: string;
          chunkIndex: number;
          pageNumber: number | null;
          sectionTitle: string | null;
          content: string;
        }>;
      }>(`/api/v1/documents/${viewingDocumentId}`),
  });

  const modelsQuery = useQuery({
    queryKey: ["models", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ models: ModelCatalogItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/models`),
  });

  const detail = detailQuery.data;

  useEffect(() => {
    if (!detail?.project) return;
    setName(detail.project.name);
    setDescription(detail.project.description ?? "");
    setInstructions(detail.project.instructions ?? "");
    setPreferredPair(
      detail.project.preferredProvider && detail.project.preferredModel
        ? `${detail.project.preferredProvider}:${detail.project.preferredModel}`
        : "",
    );
  }, [detail?.project]);

  const updateProjectMutation = useMutation({
    mutationFn: () => {
      const [prov, ...rest] = preferredPair.split(":");
      const mod = rest.join(":");
      return apiFetch(`/api/v1/projects/${projectId}`, {
        method: "PATCH",
        body: {
          name: name.trim(),
          description: description.trim() || null,
          instructions: instructions || null,
          preferredProvider: prov ? (prov as ProviderSlug) : null,
          preferredModel: mod || null,
        },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      toast({ title: "Project settings updated", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Failed to save project",
        description: err instanceof ApiError ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const deleteProjectMutation = useMutation({
    mutationFn: () => apiFetch(`/api/v1/projects/${projectId}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["projects", activeWorkspaceId] });
      toast({ title: "Project deleted", variant: "success" });
      navigate("/projects", { replace: true });
    },
  });

  const createConvMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ conversation: ConversationItem }>(`/api/v1/projects/${projectId}/conversations`, {
        method: "POST",
        body: { title: `${detail?.project.name ?? "Project"} Thread` },
      }),
    onSuccess: (res) => {
      navigate(`/c/${res.conversation.id}`);
    },
  });

  const handleFileUpload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file || !activeWorkspaceId || !projectId) return;
    setUploadProgress(5);
    try {
      await apiUploadDocument({
        workspaceId: activeWorkspaceId,
        projectId,
        file,
        onProgress: (pct) => setUploadProgress(pct),
      });
      void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["documents", activeWorkspaceId] });
      toast({ title: `Processed "${file.name}"`, variant: "success" });
    } catch (err) {
      toast({
        title: "Document upload rejected",
        description: err instanceof ApiError ? err.message : "Failed to upload document",
        variant: "error",
      });
    } finally {
      setUploadProgress(null);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    await apiFetch(`/api/v1/documents/${docId}`, { method: "DELETE" });
    void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
    toast({ title: "Document removed", variant: "info" });
  };

  const handleSearchCitations = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspaceId || !docSearchQuery.trim()) return;
    const res = await apiFetch<{
      citations: Array<{ filename: string; chunkIndex: number; content: string; score: number }>;
    }>(`/api/v1/workspaces/${activeWorkspaceId}/documents/search`, {
      method: "POST",
      body: { query: docSearchQuery.trim(), projectId },
    });
    setCitations(res.citations);
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !projectId) return;
    try {
      await apiFetch(`/api/v1/projects/${projectId}/members`, {
        method: "POST",
        body: { email: inviteEmail.trim(), role: inviteRole },
      });
      setInviteEmail("");
      void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      toast({ title: "Project member updated", variant: "success" });
    } catch (err) {
      toast({
        title: "Could not add member",
        description: err instanceof ApiError ? err.message : "Error",
        variant: "error",
      });
    }
  };

  if (detailQuery.isLoading) {
    return <div className="p-8 text-sm text-muted">Loading project...</div>;
  }

  if (!detail) {
    return (
      <div className="p-8 text-sm text-destructive">
        Project could not be loaded or access was denied by backend policy.
      </div>
    );
  }

  const canWrite = detail.access.canWrite;
  const canDelete = detail.access.canDelete;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link to="/projects" className="rounded-lg border border-border p-1.5 hover:bg-surface-muted">
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-serif text-xl font-semibold text-foreground">{detail.project.name}</h1>
                <Badge variant={canWrite ? "success" : "warning"}>
                  {canDelete ? "Owner Access" : canWrite ? "Editor Access" : "Read-Only Viewer"}
                </Badge>
              </div>
              {detail.project.description && (
                <p className="text-xs text-muted">{detail.project.description}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {canWrite && (
              <Button size="sm" onClick={() => createConvMutation.mutate()} disabled={createConvMutation.isPending}>
                <MessageSquarePlus className="h-3.5 w-3.5" />
                Start Project Chat
              </Button>
            )}
            {canDelete && (
              <Button
                variant="destructive"
                size="sm"
                onClick={() => deleteProjectMutation.mutate()}
                disabled={deleteProjectMutation.isPending}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Left 2 Columns: Settings + Documents */}
          <div className="space-y-6 lg:col-span-2">
            <Card className="space-y-4">
              <h2 className="text-sm font-semibold text-foreground">Instructions &amp; Model Preference</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Project Name</label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canWrite} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Preferred Model</label>
                  <select
                    disabled={!canWrite}
                    value={preferredPair}
                    onChange={(e) => setPreferredPair(e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
                  >
                    <option value="">Use Workspace Default</option>
                    {(modelsQuery.data?.models ?? []).map((m) => (
                      <option key={`${m.provider}:${m.modelId}`} value={`${m.provider}:${m.modelId}`}>
                        {m.provider} · {m.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Description</label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={!canWrite}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Custom System Instructions</label>
                <Textarea
                  rows={4}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  disabled={!canWrite}
                />
              </div>
              {canWrite && (
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => updateProjectMutation.mutate()}
                    disabled={updateProjectMutation.isPending}
                  >
                    {updateProjectMutation.isPending ? "Saving..." : "Save Settings"}
                  </Button>
                </div>
              )}
            </Card>

            {/* Documents & Knowledge Citations */}
            <Card className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">Project Documents</h2>
                  <p className="text-[11px] text-muted">
                    Supported formats: .pdf, .docx, .md, .txt, .json, .csv, and source code (max 10 MB PDF/DOCX, 5 MB text)
                  </p>
                </div>
                {canWrite && (
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-accent-foreground hover:opacity-90">
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload Document
                    <input
                      type="file"
                      className="sr-only"
                      onChange={(e) => void handleFileUpload(e.target.files)}
                    />
                  </label>
                )}
              </div>

              {uploadProgress !== null && (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-muted">
                    <span>Uploading &amp; chunking...</span>
                    <span>{uploadProgress}%</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
                    <div
                      className="h-full bg-accent transition-all"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {detail.documents.length === 0 ? (
                <p className="text-xs text-muted">No documents uploaded to this project yet.</p>
              ) : (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {detail.documents.map((doc) => {
                    const isDone = doc.status === "READY" || doc.status === "COMPLETED";
                    const isFailed = doc.status === "FAILED";
                    return (
                      <li key={doc.id} className="space-y-1 px-3 py-2.5 text-xs">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileText className="h-4 w-4 shrink-0 text-accent" />
                            <div className="min-w-0">
                              <p className="truncate font-medium text-foreground">{doc.filename}</p>
                              <p className="text-[11px] text-muted">
                                {doc.format ?? "TXT"} · {(doc.byteSize / 1024).toFixed(1)} KB ·{" "}
                                {doc.chunkCount} chunks
                                {doc.pageCount ? ` · ${doc.pageCount} pages` : ""}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Badge variant={isDone ? "success" : isFailed ? "destructive" : "warning"}>
                              {isDone && <CheckCircle2 className="h-3 w-3" />}
                              {isFailed && <XCircle className="h-3 w-3" />}
                              {!isDone && !isFailed && <Loader2 className="h-3 w-3 animate-spin" />}
                              {doc.status}
                            </Badge>
                            {isDone && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Inspect extracted content"
                                aria-label={`Inspect ${doc.filename}`}
                                onClick={() => setViewingDocumentId(doc.id)}
                              >
                                <Eye className="h-3.5 w-3.5 text-muted hover:text-foreground" />
                              </Button>
                            )}
                            {canWrite && (
                              <>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  title="Reprocess document"
                                  aria-label={`Reprocess ${doc.filename}`}
                                  onClick={async () => {
                                    await apiFetch(`/api/v1/documents/${doc.id}/reprocess`, {
                                      method: "POST",
                                    });
                                    void queryClient.invalidateQueries({ queryKey: ["project", projectId] });
                                    toast({ title: `Queued "${doc.filename}" for reprocessing`, variant: "info" });
                                  }}
                                >
                                  <RefreshCw className="h-3.5 w-3.5 text-muted hover:text-foreground" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`Remove ${doc.filename}`}
                                  onClick={() => void handleDeleteDocument(doc.id)}
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-muted hover:text-destructive" />
                                </Button>
                              </>
                            )}
                          </div>
                        </div>
                        {doc.errorMessage && (
                          <p className="rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                            {doc.errorMessage}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Search Citations */}
              <form onSubmit={handleSearchCitations} className="flex gap-2">
                <Input
                  value={docSearchQuery}
                  onChange={(e) => setDocSearchQuery(e.target.value)}
                  placeholder="Search document chunks &amp; citations..."
                  className="text-xs"
                />
                <Button type="submit" variant="outline" size="sm">
                  <Search className="h-3.5 w-3.5" />
                  Search
                </Button>
              </form>

              {citations.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-foreground">Matching Citations</p>
                  {citations.map((cit, i) => (
                    <div key={i} className="rounded-lg border border-border bg-surface-muted/40 p-2.5 text-xs">
                      <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-accent">
                        <button
                          type="button"
                          onClick={() => cit.documentId && setViewingDocumentId(cit.documentId)}
                          className="text-left hover:underline cursor-pointer"
                        >
                          {cit.filename} · Chunk #{cit.chunkIndex + 1}
                          {cit.pageNumber ? ` · Page ${cit.pageNumber}` : ""}
                          {cit.sectionTitle ? ` · ${cit.sectionTitle}` : ""}
                        </button>
                        <span>Score {typeof cit.score === "number" ? cit.score.toFixed(3).replace(/\.000$/, "") : cit.score}</span>
                      </div>
                      <p className="line-clamp-3 text-muted">{cit.content}</p>
                    </div>
                  ))}
                </div>
              )}

              <Dialog open={Boolean(viewingDocumentId)} onOpenChange={(v) => !v && setViewingDocumentId(null)}>
                <DialogContent className="max-w-2xl">
                  <DialogHeader>
                    <DialogTitle>{viewDocQuery.data?.document.filename ?? "Document Content"}</DialogTitle>
                    <DialogDescription>
                      {viewDocQuery.data?.document.format} · {viewDocQuery.data?.chunks.length ?? 0} indexed chunks
                      {viewDocQuery.data?.document.pageCount
                        ? ` · ${viewDocQuery.data.document.pageCount} page(s)`
                        : ""}
                    </DialogDescription>
                  </DialogHeader>
                  <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1 text-xs">
                    {(viewDocQuery.data?.chunks ?? []).map((chunk) => (
                      <div key={chunk.id} className="rounded-lg border border-border bg-surface-muted/40 p-3">
                        <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-accent">
                          <span>Chunk #{chunk.chunkIndex + 1}</span>
                          {chunk.pageNumber && <span>Page {chunk.pageNumber}</span>}
                          {chunk.sectionTitle && <span>{chunk.sectionTitle}</span>}
                        </div>
                        <p className="whitespace-pre-wrap text-foreground">{chunk.content}</p>
                      </div>
                    ))}
                  </div>
                </DialogContent>
              </Dialog>
            </Card>

            {/* Project Knowledge & Memory */}
            <Card className="space-y-4">
              <div className="flex items-center gap-2">
                <Brain className="h-4 w-4 text-accent" />
                <div>
                  <h2 className="text-sm font-semibold text-foreground">Project Knowledge &amp; Memory</h2>
                  <p className="text-[11px] text-muted">
                    Approved project facts and instructions injected selectively into project conversations.
                  </p>
                </div>
              </div>

              {canWrite && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!memTitle.trim() || !memContent.trim() || !projectId) return;
                    try {
                      await apiFetch(`/api/v1/projects/${projectId}/memories`, {
                        method: "POST",
                        body: {
                          memoryType: memType,
                          status: "APPROVED",
                          title: memTitle.trim(),
                          content: memContent.trim(),
                        },
                      });
                      setMemTitle("");
                      setMemContent("");
                      void queryClient.invalidateQueries({ queryKey: ["project-memories", projectId] });
                      toast({ title: "Project memory saved", variant: "success" });
                    } catch (err) {
                      toast({
                        title: "Memory rejected",
                        description: err instanceof ApiError ? err.message : "Validation error",
                        variant: "error",
                      });
                    }
                  }}
                  className="space-y-2 rounded-xl border border-border bg-surface-muted/30 p-3"
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={memTitle}
                      onChange={(e) => setMemTitle(e.target.value)}
                      placeholder="Memory title (e.g. Primary AWS Region)"
                      className="h-8 text-xs"
                    />
                    <select
                      value={memType}
                      onChange={(e) => setMemType(e.target.value as typeof memType)}
                      className="h-8 rounded-lg border border-border bg-surface px-2.5 text-xs"
                    >
                      <option value="USER_FACT">User-Approved Fact</option>
                      <option value="PROJECT_INSTRUCTION">Project Instruction</option>
                      <option value="PROJECT_PREFERENCE">Project Preference</option>
                      <option value="DOCUMENT_KNOWLEDGE">Document Knowledge</option>
                      <option value="CONVERSATION_SUMMARY">Conversation Summary</option>
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={memContent}
                      onChange={(e) => setMemContent(e.target.value)}
                      placeholder="Concise project knowledge (no API keys or secrets)..."
                      className="h-8 flex-1 text-xs"
                    />
                    <Button type="submit" size="sm">
                      <Plus className="h-3.5 w-3.5" />
                      Add Memory
                    </Button>
                  </div>
                </form>
              )}

              {(memoriesQuery.data?.memories ?? []).length === 0 ? (
                <p className="text-xs text-muted">No project memory entries yet.</p>
              ) : (
                <ul className="space-y-2">
                  {(memoriesQuery.data?.memories ?? []).map((mem) => (
                    <li
                      key={mem.id}
                      className="rounded-xl border border-border bg-surface p-3 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-foreground">{mem.title}</span>
                            <Badge variant="accent">{mem.memoryType}</Badge>
                            <Badge variant={mem.status === "APPROVED" ? "success" : "warning"}>
                              {mem.status}
                            </Badge>
                            <Badge>v{mem.version}</Badge>
                          </div>
                          <p className="mt-1.5 text-foreground">{mem.content}</p>
                          {mem.sourceRef && (
                            <p className="mt-1 text-[11px] text-muted">Source: {mem.sourceRef}</p>
                          )}
                        </div>
                        {canWrite && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete memory ${mem.title}`}
                            onClick={async () => {
                              await apiFetch(`/api/v1/memories/${mem.id}`, { method: "DELETE" });
                              void queryClient.invalidateQueries({
                                queryKey: ["project-memories", projectId],
                              });
                              toast({ title: "Memory deleted", variant: "info" });
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-muted hover:text-destructive" />
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {/* Right Column: Project Threads, Access Control, Activity */}
          <div className="space-y-6">
            <Card className="space-y-3">
              <h2 className="text-sm font-semibold text-foreground">Project Conversations</h2>
              {detail.conversations.length === 0 ? (
                <p className="text-xs text-muted">No conversations started yet.</p>
              ) : (
                <ul className="space-y-1.5">
                  {detail.conversations.map((c) => (
                    <li key={c.id}>
                      <Link
                        to={`/c/${c.id}`}
                        className="block truncate rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-surface-muted"
                      >
                        {c.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {activeWorkspace?.type === "ORGANIZATION" && (
              <Card className="space-y-3">
                <div className="flex items-center gap-1.5">
                  <Shield className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold text-foreground">Project Access Control</h2>
                </div>
                {detail.members.length === 0 ? (
                  <p className="text-[11px] text-muted">
                    Open to all active workspace members unless explicit project members are assigned.
                  </p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {detail.members.map((m) => (
                      <li key={m.id} className="flex items-center justify-between rounded-md bg-surface-muted/50 px-2.5 py-1.5">
                        <span className="truncate">{m.user.email}</span>
                        <Badge>{m.role}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
                {canDelete && (
                  <form onSubmit={handleAddMember} className="space-y-2 border-t border-border pt-2">
                    <Input
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="member@org.com"
                      className="h-8 text-xs"
                    />
                    <div className="flex gap-2">
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as "OWNER" | "EDITOR" | "VIEWER")}
                        className="h-8 flex-1 rounded-lg border border-border bg-surface px-2 text-xs"
                      >
                        <option value="EDITOR">Editor</option>
                        <option value="VIEWER">Viewer</option>
                        <option value="OWNER">Owner</option>
                      </select>
                      <Button type="submit" size="sm" variant="outline">
                        <UserPlus className="h-3.5 w-3.5" />
                        Assign
                      </Button>
                    </div>
                  </form>
                )}
              </Card>
            )}

            <Card className="space-y-3">
              <div className="flex items-center gap-1.5">
                <Activity className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-semibold text-foreground">Project Activity</h2>
              </div>
              {detail.activity.length === 0 ? (
                <p className="text-xs text-muted">No recorded activity yet.</p>
              ) : (
                <ul className="space-y-2 text-[11px]">
                  {detail.activity.map((ev) => (
                    <li key={ev.id} className="flex items-center justify-between text-muted">
                      <span className="font-mono text-foreground">{ev.action}</span>
                      <span>{new Date(ev.createdAt).toLocaleTimeString()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
