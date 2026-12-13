import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ArtifactKind } from "@nexvision/artifacts";
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  GitBranch,
  ImagePlus,
  Loader2,
  Paperclip,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Wrench,
  X,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { consumeSseStream } from "@/lib/sse";
import { useToast } from "@/lib/toast";
import type {
  ArtifactDetailResponse,
  ArtifactItem,
  BranchItem,
  ContentBlock,
  ConversationItem,
  MessageItem,
  ModelCatalogItem,
  ModelPreferenceItem,
  ProjectDocumentItem,
  ProviderSlug,
} from "@/lib/types";
const ArtifactWorkspace = lazy(() =>
  import("@/components/ArtifactWorkspace").then((m) => ({ default: m.ArtifactWorkspace }))
);
const MarkdownRenderer = lazy(() =>
  import("@/components/MarkdownRenderer").then((m) => ({ default: m.MarkdownRenderer }))
);
import { ModelSelector, type SelectedModelConfig } from "@/components/ModelSelector";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Input";

interface ConversationDetailResponse {
  readonly conversation: ConversationItem;
  readonly branches: readonly BranchItem[];
  readonly activeThread: readonly MessageItem[];
}

interface PendingAttachmentImage {
  readonly name: string;
  readonly mediaType: string;
  readonly data: string;
}

export function ChatWorkspacePage() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const [searchParams] = useSearchParams();
  const projectIdFromQuery = searchParams.get("projectId") ?? undefined;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();

  const [prompt, setPrompt] = useState("");
  const [modelConfig, setModelConfig] = useState<SelectedModelConfig>({
    mode: "auto",
    strategy: "balanced",
  });
  const [attachedDocIds, setAttachedDocIds] = useState<string[]>([]);
  const [attachedImages, setAttachedImages] = useState<PendingAttachmentImage[]>([]);
  const [showDocPicker, setShowDocPicker] = useState(false);

  // Streaming state
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeGenerationId, setActiveGenerationId] = useState<string | null>(null);
  const [streamingAssistantId, setStreamingAssistantId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [streamingThinking, setStreamingThinking] = useState("");
  const [streamingModelLabel, setStreamingModelLabel] = useState<string | null>(null);
  const [lastSequence, setLastSequence] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const streamingTextRef = useRef("");

  // UI state
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const modelsQuery = useQuery({
    queryKey: ["models", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ models: ModelCatalogItem[]; preference: ModelPreferenceItem | null }>(
        `/api/v1/workspaces/${activeWorkspaceId}/models`,
      ),
  });

  useEffect(() => {
    const pref = modelsQuery.data?.preference;
    const catalog = modelsQuery.data?.models ?? [];
    if (!pref) {
      const firstReady = catalog.find((m) => m.configuredInWorkspace && !m.blockedByOrg);
      if (firstReady) {
        setModelConfig((cur) =>
          cur.provider ? cur : { mode: "manual", provider: firstReady.provider, model: firstReady.modelId, strategy: "balanced" },
        );
      }
      return;
    }
    setModelConfig({
      mode: pref.mode === "AUTO" ? "auto" : "manual",
      strategy: pref.strategy,
      ...(pref.preferredProvider ? { provider: pref.preferredProvider } : {}),
      ...(pref.preferredModel ? { model: pref.preferredModel } : {}),
    });
  }, [modelsQuery.data?.preference, modelsQuery.data?.models]);

  const conversationQuery = useQuery({
    queryKey: ["conversation", conversationId],
    enabled: Boolean(conversationId),
    queryFn: () => apiFetch<ConversationDetailResponse>(`/api/v1/conversations/${conversationId}`),
  });

  const documentsQuery = useQuery({
    queryKey: ["documents", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ documents: ProjectDocumentItem[] }>(
        `/api/v1/workspaces/${activeWorkspaceId}/documents`,
      ),
  });

  const convArtifactsQuery = useQuery({
    queryKey: ["artifacts", activeWorkspaceId, conversationId],
    enabled: Boolean(activeWorkspaceId && conversationId),
    queryFn: () =>
      apiFetch<{ artifacts: ArtifactItem[] }>(
        `/api/v1/workspaces/${activeWorkspaceId}/artifacts?conversationId=${conversationId}`,
      ),
  });

  const artifactDetailQuery = useQuery({
    queryKey: ["artifact-detail", activeArtifactId],
    enabled: Boolean(activeArtifactId),
    queryFn: () => apiFetch<ArtifactDetailResponse>(`/api/v1/artifacts/${activeArtifactId}`),
  });

  const readyDocuments = useMemo(
    () =>
      (documentsQuery.data?.documents ?? []).filter(
        (d) => d.status === "READY" || d.status === "COMPLETED",
      ),
    [documentsQuery.data?.documents],
  );

  const activeConversation = conversationQuery.data?.conversation ?? null;
  const branches = conversationQuery.data?.branches ?? [];
  const activeThread = conversationQuery.data?.activeThread ?? [];

  useEffect(() => {
    if (activeConversation) {
      setTitleDraft(activeConversation.title);
    }
  }, [activeConversation]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeThread.length, streamingText]);

  const createArtifactMutation = useMutation({
    mutationFn: async (candidate: {
      readonly kind: ArtifactKind;
      readonly title: string;
      readonly language?: string;
      readonly content: string;
      readonly targetConversationId?: string;
    }) => {
      if (!activeWorkspaceId) throw new Error("Workspace missing");
      const convIdForArtifact = candidate.targetConversationId ?? conversationId;
      return apiFetch<ArtifactDetailResponse>(
        `/api/v1/workspaces/${activeWorkspaceId}/artifacts`,
        {
          method: "POST",
          body: {
            kind: candidate.kind,
            title: candidate.title,
            content: candidate.content,
            ...(candidate.language ? { language: candidate.language } : {}),
            ...(convIdForArtifact ? { conversationId: convIdForArtifact } : {}),
            ...(activeConversation?.projectId ? { projectId: activeConversation.projectId } : {}),
          },
        },
      );
    },
    onSuccess: (res) => {
      setActiveArtifactId(res.artifact.id);
      void queryClient.invalidateQueries({
        queryKey: ["artifacts", activeWorkspaceId, res.artifact.conversationId ?? conversationId],
      });
      toast({ title: `Opened artifact "${res.artifact.title}"`, variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Could not open artifact",
        description: err instanceof ApiError ? err.message : "Validation error",
        variant: "error",
      });
    },
  });

  const saveArtifactVersionMutation = useMutation({
    mutationFn: (input: { artifactId: string; content: string; changeSummary: string }) =>
      apiFetch<ArtifactDetailResponse>(`/api/v1/artifacts/${input.artifactId}/versions`, {
        method: "POST",
        body: { content: input.content, changeSummary: input.changeSummary },
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(["artifact-detail", res.artifact.id], res);
      toast({ title: `Saved version v${res.artifact.latestVersionNumber}`, variant: "success" });
    },
  });

  const handleSseEvent = useCallback(
    (seq: number, eventType: string, payload: Record<string, unknown>, targetConvId: string) => {
      setLastSequence(seq);

      if (eventType === "message.start" || eventType === "generation.started") {
        if (typeof payload.generationId === "string") setActiveGenerationId(payload.generationId);
        if (typeof payload.assistantMessageId === "string") setStreamingAssistantId(payload.assistantMessageId);
        if (typeof payload.provider === "string" && typeof payload.model === "string") {
          setStreamingModelLabel(`${payload.provider}:${payload.model}`);
        }
      } else if (eventType === "content.delta" || eventType === "message.delta") {
        const delta =
          typeof payload.delta === "string"
            ? payload.delta
            : typeof payload.text === "string"
              ? payload.text
              : "";
        if (delta) {
          streamingTextRef.current += delta;
          setStreamingText(streamingTextRef.current);
        }
      } else if (eventType === "thinking.delta") {
        const delta =
          typeof payload.delta === "string"
            ? payload.delta
            : typeof payload.text === "string"
              ? payload.text
              : "";
        if (delta) {
          setStreamingThinking((prev) => prev + delta);
        }
      } else if (eventType === "message.done") {
        const completedText =
          (typeof payload.textContent === "string" && payload.textContent) ||
          streamingTextRef.current;
        streamingTextRef.current = "";
        setIsStreaming(false);
        setActiveGenerationId(null);
        setStreamingAssistantId(null);
        setStreamingText("");
        setStreamingThinking("");
        void queryClient.invalidateQueries({ queryKey: ["conversation", targetConvId] });
        void queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspaceId] });

        if (completedText && (completedText.includes("<nvArtifact") || completedText.includes("```"))) {
          void import("@nexvision/artifacts").then(({ extractArtifactsFromMarkdown }) => {
            const candidates = extractArtifactsFromMarkdown(completedText);
            if (candidates[0] && activeWorkspaceId) {
              void createArtifactMutation.mutate({
                ...candidates[0],
                targetConversationId: targetConvId,
              });
            }
          });
        }
      } else if (eventType === "generation.stopped") {
        streamingTextRef.current = "";
        setIsStreaming(false);
        setActiveGenerationId(null);
        setStreamingAssistantId(null);
        setStreamingText("");
        setStreamingThinking("");
        void queryClient.invalidateQueries({ queryKey: ["conversation", targetConvId] });
      } else if (eventType === "generation.error") {
        streamingTextRef.current = "";
        setIsStreaming(false);
        setActiveGenerationId(null);
        setStreamingAssistantId(null);
        setStreamingText("");
        setStreamingThinking("");
        const errMsg = typeof payload.message === "string" ? payload.message : "Generation failed.";
        setStreamError(errMsg);
        void queryClient.invalidateQueries({ queryKey: ["conversation", targetConvId] });
      }
    },
    [activeWorkspaceId, createArtifactMutation, queryClient],
  );

  const dispatchTurn = useCallback(
    async (opts: {
      readonly text?: string;
      readonly editMessageId?: string;
      readonly regenerateFromUserMessageId?: string;
    }) => {
      if (isStreaming || !activeWorkspaceId) return;

      if (modelConfig.mode === "manual" && (!modelConfig.provider || !modelConfig.model)) {
        toast({
          title: "Select a configured model first",
          description: "Configure a provider API key in Model Hub or choose an enabled model.",
          variant: "error",
        });
        return;
      }

      setStreamError(null);
      setIsStreaming(true);
      streamingTextRef.current = "";
      setStreamingText("");
      setStreamingThinking("");
      setStreamingModelLabel(
        modelConfig.mode === "manual" && modelConfig.provider && modelConfig.model
          ? `${modelConfig.provider}:${modelConfig.model}`
          : "auto-routing",
      );

      let targetConversationId = conversationId;
      try {
        if (!targetConversationId) {
          const titleCandidate = (opts.text ?? "New Conversation").trim().slice(0, 80) || "New Conversation";
          const created = await apiFetch<{ conversation: ConversationItem }>(
            `/api/v1/workspaces/${activeWorkspaceId}/conversations`,
            {
              method: "POST",
              body: {
                title: titleCandidate,
                ...(projectIdFromQuery ? { projectId: projectIdFromQuery } : {}),
              },
            },
          );
          targetConversationId = created.conversation.id;
          void queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspaceId] });
          navigate(`/c/${targetConversationId}`, { replace: true });
        }

        const contentBlocks: ContentBlock[] = [];
        for (const img of attachedImages) {
          contentBlocks.push({
            type: "image",
            source: { kind: "base64", mediaType: img.mediaType, data: img.data },
          });
        }
        if (opts.text?.trim()) {
          contentBlocks.push({ type: "text", text: opts.text.trim() });
        }

        const idempotencyKey = crypto.randomUUID();
        const controller = new AbortController();
        abortControllerRef.current = controller;

        setPrompt("");
        const usedDocIds = [...attachedDocIds];
        setAttachedDocIds([]);
        setAttachedImages([]);

        await consumeSseStream({
          url: `/api/v1/conversations/${targetConversationId}/messages`,
          method: "POST",
          idempotencyKey,
          signal: controller.signal,
          body: {
            ...(contentBlocks.length > 0 ? { contentBlocks } : {}),
            ...(usedDocIds.length > 0 ? { attachedDocumentIds: usedDocIds } : {}),
            ...(opts.editMessageId ? { editMessageId: opts.editMessageId } : {}),
            ...(opts.regenerateFromUserMessageId
              ? { regenerateFromUserMessageId: opts.regenerateFromUserMessageId }
              : {}),
            ...(activeConversation?.activeBranchId ? { branchId: activeConversation.activeBranchId } : {}),
            mode: modelConfig.mode,
            strategy: modelConfig.strategy,
            ...(modelConfig.mode === "manual"
              ? { provider: modelConfig.provider, model: modelConfig.model }
              : {}),
          },
          onEvent: (ev) => handleSseEvent(ev.seq, ev.event, ev.payload, targetConversationId!),
        });
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          const msg = err instanceof ApiError ? err.message : (err as Error).message || "Streaming error";
          setStreamError(msg);
          toast({ title: "Generation error", description: msg, variant: "error" });
        }
        setIsStreaming(false);
        setActiveGenerationId(null);
        setStreamingAssistantId(null);
      } finally {
        abortControllerRef.current = null;
        if (targetConversationId) {
          void queryClient.invalidateQueries({ queryKey: ["conversation", targetConversationId] });
        }
      }
    },
    [
      activeConversation?.activeBranchId,
      activeWorkspaceId,
      attachedDocIds,
      attachedImages,
      conversationId,
      handleSseEvent,
      isStreaming,
      modelConfig,
      navigate,
      projectIdFromQuery,
      queryClient,
      toast,
    ],
  );

  const handleStop = async () => {
    const genId = activeGenerationId;
    abortControllerRef.current?.abort();
    if (genId) {
      try {
        await apiFetch(`/api/v1/generations/${genId}/stop`, { method: "POST" });
      } catch {
        // Already completed or aborted
      }
    }
    setIsStreaming(false);
    setActiveGenerationId(null);
    if (conversationId) {
      void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    }
  };

  const handleReconnect = async () => {
    if (!activeGenerationId || !conversationId || isStreaming) return;
    setIsStreaming(true);
    setStreamError(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      await consumeSseStream({
        url: `/api/v1/generations/${activeGenerationId}/events`,
        method: "GET",
        lastEventId: lastSequence,
        signal: controller.signal,
        onEvent: (ev) => handleSseEvent(ev.seq, ev.event, ev.payload, conversationId),
      });
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setStreamError(err instanceof ApiError ? err.message : "Reconnect failed");
      }
      setIsStreaming(false);
    }
  };

  const handleBranchAction = async (body: {
    action: "create" | "switch";
    branchId?: string;
    forkFromMessageId?: string | null;
    name?: string;
  }) => {
    if (!conversationId) return;
    await apiFetch(`/api/v1/conversations/${conversationId}/branch`, {
      method: "POST",
      body,
    });
    void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    toast({
      title: body.action === "create" ? "Created conversation branch" : "Switched branch",
      variant: "success",
    });
  };

  const handleRenameConversation = async () => {
    if (!conversationId || !titleDraft.trim()) {
      setEditingTitle(false);
      return;
    }
    await apiFetch(`/api/v1/conversations/${conversationId}`, {
      method: "PATCH",
      body: { title: titleDraft.trim() },
    });
    setEditingTitle(false);
    void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    void queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspaceId] });
  };

  const handleImageFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files).slice(0, 3)) {
      if (!file.type.startsWith("image/")) {
        toast({ title: "Unsupported image", description: `${file.name} is not an image file.`, variant: "error" });
        continue;
      }
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.split(",")[1] ?? "";
      if (base64) {
        setAttachedImages((prev) => [...prev, { name: file.name, mediaType: file.type, data: base64 }]);
      }
    }
  };

  const copyMessage = async (msg: MessageItem) => {
    try {
      await navigator.clipboard.writeText(msg.textContent);
      setCopiedMsgId(msg.id);
      setTimeout(() => setCopiedMsgId((cur) => (cur === msg.id ? null : cur)), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const visibleMessages = useMemo(() => {
    if (!streamingAssistantId) return activeThread;
    return activeThread.filter((m) => m.id !== streamingAssistantId);
  }, [activeThread, streamingAssistantId]);

  const artifactList = convArtifactsQuery.data?.artifacts ?? [];
  const activeArtifactDetail = artifactDetailQuery.data;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Main Conversation Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Conversation Header */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/60 px-4 py-2.5 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            {editingTitle ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRenameConversation();
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void handleRenameConversation()}
                  autoFocus
                  className="h-7 rounded-md border border-border bg-surface px-2 text-sm font-semibold"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => conversationId && setEditingTitle(true)}
                className="flex items-center gap-1.5 truncate text-left text-sm font-semibold text-foreground hover:opacity-80 cursor-pointer"
                title={conversationId ? "Click to rename conversation" : undefined}
              >
                <span className="truncate">{activeConversation?.title ?? "New Conversation"}</span>
                {conversationId && <Pencil className="h-3 w-3 shrink-0 text-muted" />}
              </button>
            )}

            {activeConversation?.projectId && (
              <Link to={`/projects/${activeConversation.projectId}`}>
                <Badge variant="accent">Project Thread</Badge>
              </Link>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {branches.length > 0 && (
              <div className="flex items-center gap-1">
                <GitBranch className="h-3.5 w-3.5 text-muted" />
                <select
                  aria-label="Active branch"
                  value={activeConversation?.activeBranchId ?? ""}
                  onChange={(e) =>
                    void handleBranchAction({ action: "switch", branchId: e.target.value })
                  }
                  className="h-7 rounded-md border border-border bg-surface px-2 text-xs text-foreground"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {conversationId && (
              <>
                <a
                  href={`/api/v1/conversations/${conversationId}/export?format=markdown`}
                  download
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                >
                  <Download className="h-3 w-3" />
                  Export
                </a>
                {artifactList.length > 0 && (
                  <Button
                    variant={activeArtifactId ? "default" : "outline"}
                    size="sm"
                    className="h-7"
                    onClick={() =>
                      setActiveArtifactId((cur) => (cur ? null : artifactList[0]?.id ?? null))
                    }
                  >
                    <Sparkles className="h-3 w-3" />
                    Artifacts ({artifactList.length})
                  </Button>
                )}
              </>
            )}
          </div>
        </header>

        {/* Thread Scroll Area */}
        <div className="flex-1 overflow-y-auto px-4 py-6 lg:px-8">
          <div className="mx-auto max-w-3xl space-y-6">
            {!conversationId && visibleMessages.length === 0 && !isStreaming && (
              <div className="flex flex-col items-center justify-center py-14 text-center">
                <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/12 text-accent">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
                  How can NEXVISION AI help today?
                </h1>
                <p className="mt-2 max-w-md text-sm text-muted">
                  Choose any configured provider manually or let capability-aware Auto Routing pick
                  the optimal model for reasoning, coding, or document synthesis.
                </p>
                <div className="mt-6 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {[
                    "Build a clean React dashboard artifact showing token usage trends",
                    "Review this TypeScript service architecture for concurrency & SSRF risks",
                    "Compare SQL indexing options for multi-tenant PostgreSQL workloads",
                    "Draft an engineering ADR with rollback steps and observability metrics",
                  ].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => setPrompt(sample)}
                      className="rounded-xl border border-border bg-surface p-3 text-left text-xs text-foreground transition-colors hover:border-accent/50 hover:bg-surface-muted/40 cursor-pointer"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {visibleMessages.map((msg, idx) => {
              const isUser = msg.role === "USER";
              const prevUserMsg = !isUser
                ? [...visibleMessages.slice(0, idx)].reverse().find((m) => m.role === "USER")
                : undefined;
              const thinkingBlocks = msg.contentBlocks.filter((b) => b.type === "thinking");
              const toolUseBlocks = msg.contentBlocks.filter((b) => b.type === "tool_use");
              const toolResultBlocks = msg.contentBlocks.filter((b) => b.type === "tool_result");
              const imageBlocks = msg.contentBlocks.filter((b) => b.type === "image");

              return (
                <article
                  key={msg.id}
                  data-testid={`message-${msg.role.toLowerCase()}`}
                  className={`group rounded-2xl p-4 ${
                    isUser
                      ? "ml-auto max-w-[88%] border border-border bg-surface-muted/70"
                      : "border border-transparent bg-transparent"
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-muted">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold uppercase tracking-wide text-foreground">
                        {isUser ? "You" : "Assistant"}
                      </span>
                      {!isUser && msg.providerSlug && msg.modelId && (
                        <Badge>
                          {msg.providerSlug}:{msg.modelId}
                        </Badge>
                      )}
                      {msg.status === "STOPPED" && <Badge variant="warning">Stopped</Badge>}
                      {msg.status === "FAILED" && <Badge variant="destructive">Failed</Badge>}
                      {msg.isEdited && <Badge>Edited</Badge>}
                    </div>
                  </div>

                  {imageBlocks.length > 0 && (
                    <div className="mb-3 flex flex-wrap gap-2">
                      {imageBlocks.map((img, i) =>
                        img.type === "image" && img.source.kind === "base64" ? (
                          <img
                            key={i}
                            alt="User attachment"
                            src={`data:${img.source.mediaType};base64,${img.source.data}`}
                            className="max-h-40 rounded-lg border border-border object-contain"
                          />
                        ) : null,
                      )}
                    </div>
                  )}

                  {thinkingBlocks.length > 0 && (
                    <div className="mb-3 rounded-xl border border-border bg-surface-muted/40">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedThinking((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                        }
                        className="flex w-full items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted hover:text-foreground cursor-pointer"
                      >
                        {expandedThinking[msg.id] ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <Brain className="h-3.5 w-3.5 text-accent" />
                        Reasoning Trace
                      </button>
                      {expandedThinking[msg.id] && (
                        <div className="border-t border-border px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted">
                          {thinkingBlocks
                            .map((t) => (t.type === "thinking" ? (t.thinking ?? t.text ?? "") : ""))
                            .join("\n")}
                        </div>
                      )}
                    </div>
                  )}

                  {toolUseBlocks.map((tu, i) =>
                    tu.type === "tool_use" ? (
                      <div
                        key={i}
                        className="mb-2 rounded-lg border border-border bg-surface p-2.5 text-xs"
                      >
                        <div className="flex items-center gap-1.5 font-medium text-foreground">
                          <Wrench className="h-3.5 w-3.5 text-accent" />
                          Tool Call: {tu.name}
                        </div>
                        <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-muted">
                          {JSON.stringify(tu.input, null, 2)}
                        </pre>
                      </div>
                    ) : null,
                  )}

                  {toolResultBlocks.map((tr, i) =>
                    tr.type === "tool_result" ? (
                      <div
                        key={i}
                        className="mb-2 rounded-lg border border-border bg-surface-muted/50 p-2.5 text-xs"
                      >
                        <p className="font-medium text-muted">Tool Output ({tr.toolUseId})</p>
                        <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-foreground">
                          {tr.content}
                        </pre>
                      </div>
                    ) : null,
                  )}

                  {editingMessageId === msg.id ? (
                    <div className="space-y-2">
                      <Textarea
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        rows={3}
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() => {
                            const val = editingText.trim();
                            setEditingMessageId(null);
                            if (val) void dispatchTurn({ text: val, editMessageId: msg.id });
                          }}
                        >
                          Save &amp; Resend
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setEditingMessageId(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : isUser ? (
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                      {msg.textContent}
                    </p>
                  ) : (
                    <Suspense
                      fallback={
                        <div className="whitespace-pre-wrap text-sm text-foreground/90">
                          {msg.textContent}
                        </div>
                      }
                    >
                      <MarkdownRenderer
                        content={msg.textContent || (msg.status === "FAILED" ? "Generation failed before output." : "")}
                        onOpenArtifact={(candidate) => createArtifactMutation.mutate(candidate)}
                      />
                    </Suspense>
                  )}

                  {/* Message actions */}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => void copyMessage(msg)}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted hover:bg-surface-muted hover:text-foreground cursor-pointer"
                    >
                      {copiedMsgId === msg.id ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
                      Copy
                    </button>
                    {isUser && !isStreaming && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMessageId(msg.id);
                          setEditingText(msg.textContent);
                        }}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted hover:bg-surface-muted hover:text-foreground cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>
                    )}
                    {!isUser && prevUserMsg && !isStreaming && (
                      <button
                        type="button"
                        onClick={() => void dispatchTurn({ regenerateFromUserMessageId: prevUserMsg.id })}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted hover:bg-surface-muted hover:text-foreground cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {msg.status === "FAILED" ? "Retry" : "Regenerate"}
                      </button>
                    )}
                    {conversationId && !isStreaming && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleBranchAction({
                            action: "create",
                            forkFromMessageId: msg.id,
                            name: `fork-${msg.sequenceNumber}`,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted hover:bg-surface-muted hover:text-foreground cursor-pointer"
                      >
                        <GitBranch className="h-3 w-3" />
                        Fork branch
                      </button>
                    )}
                  </div>
                </article>
              );
            })}

            {/* Active Streaming Turn */}
            {isStreaming && (
              <article
                data-testid="streaming-assistant-message"
                className="rounded-2xl border border-accent/25 bg-surface p-4 shadow-xs"
              >
                <div className="mb-2 flex items-center justify-between text-[11px] text-muted">
                  <div className="flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    <span className="font-semibold uppercase text-foreground">Assistant</span>
                    {streamingModelLabel && <Badge variant="accent">{streamingModelLabel}</Badge>}
                  </div>
                  <span>Live SSE stream · seq #{lastSequence}</span>
                </div>

                {streamingThinking && (
                  <div className="mb-3 rounded-lg border border-border bg-surface-muted/50 p-2.5 font-mono text-xs whitespace-pre-wrap text-muted">
                    {streamingThinking}
                  </div>
                )}

                {streamingText ? (
                  <Suspense
                    fallback={
                      <div className="whitespace-pre-wrap text-sm text-foreground/90">
                        {streamingText}
                      </div>
                    }
                  >
                    <MarkdownRenderer content={streamingText} />
                  </Suspense>
                ) : (
                  <p className="text-xs text-muted">Waiting for model tokens...</p>
                )}
              </article>
            )}

            {streamError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{streamError}</span>
                </div>
                {activeGenerationId && (
                  <Button size="sm" variant="outline" onClick={() => void handleReconnect()}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reconnect stream
                  </Button>
                )}
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Composer */}
        <footer className="border-t border-border bg-surface/80 px-4 py-3 lg:px-8">
          <div className="mx-auto max-w-3xl space-y-2.5">
            <ModelSelector
              models={modelsQuery.data?.models ?? []}
              value={modelConfig}
              onChange={setModelConfig}
              disabled={isStreaming}
            />

            {/* Attached Documents / Images Chips */}
            {(attachedDocIds.length > 0 || attachedImages.length > 0) && (
              <div className="flex flex-wrap gap-1.5">
                {attachedDocIds.map((id) => {
                  const doc = readyDocuments.find((d) => d.id === id);
                  return (
                    <Badge key={id} variant="accent">
                      <FileText className="h-3 w-3" />
                      {doc?.filename ?? id.slice(0, 8)}
                      <button
                        type="button"
                        onClick={() => setAttachedDocIds((p) => p.filter((x) => x !== id))}
                        className="ml-1 hover:text-foreground cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  );
                })}
                {attachedImages.map((img, i) => (
                  <Badge key={i} variant="default">
                    <ImagePlus className="h-3 w-3" />
                    {img.name}
                    <button
                      type="button"
                      onClick={() => setAttachedImages((p) => p.filter((_, idx) => idx !== i))}
                      className="ml-1 hover:text-foreground cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            {showDocPicker && (
              <div className="rounded-xl border border-border bg-surface p-2.5 text-xs">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-medium text-foreground">Attach Ready Workspace Documents</span>
                  <Link to="/projects" className="text-accent hover:underline">
                    Upload in Projects
                  </Link>
                </div>
                {readyDocuments.length === 0 ? (
                  <p className="text-muted">No processed documents yet. Upload text/code files in Projects.</p>
                ) : (
                  <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                    {readyDocuments.map((doc) => {
                      const selected = attachedDocIds.includes(doc.id);
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() =>
                            setAttachedDocIds((p) =>
                              selected ? p.filter((x) => x !== doc.id) : [...p, doc.id],
                            )
                          }
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 cursor-pointer ${
                            selected
                              ? "border-accent bg-accent/12 text-accent"
                              : "border-border bg-surface-muted text-foreground"
                          }`}
                        >
                          <FileText className="h-3 w-3" />
                          {doc.filename}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-2xl border border-border bg-surface p-2 shadow-xs focus-within:ring-2 focus-within:ring-accent/40">
              <div className="flex items-center gap-0.5 pb-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={isStreaming}
                  onClick={() => setShowDocPicker((v) => !v)}
                  title="Attach workspace documents"
                  aria-label="Attach documents"
                >
                  <Paperclip className="h-4 w-4 text-muted" />
                </Button>
                <label
                  title="Attach image"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-surface-muted hover:text-foreground"
                >
                  <ImagePlus className="h-4 w-4" />
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => void handleImageFiles(e.target.files)}
                  />
                </label>
              </div>

              <textarea
                aria-label="Message prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (prompt.trim() && !isStreaming) {
                      void dispatchTurn({ text: prompt });
                    }
                  }
                }}
                placeholder="Ask NEXVISION AI anything... (Enter to send, Shift+Enter for newline)"
                rows={2}
                disabled={isStreaming}
                className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent py-1.5 text-sm text-foreground placeholder:text-muted/70 focus:outline-none"
              />

              {isStreaming ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => void handleStop()}
                  aria-label="Stop generation"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Stop
                </Button>
              ) : (
                <Button
                  type="button"
                  size="icon"
                  disabled={!prompt.trim() && attachedImages.length === 0}
                  onClick={() => void dispatchTurn({ text: prompt })}
                  aria-label="Send message"
                >
                  <Send className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </footer>
      </div>

      {/* Side-by-Side Artifact Drawer */}
      {activeArtifactId && activeArtifactDetail && (
        <div className="fixed inset-0 z-40 lg:static lg:z-auto lg:w-[46%] lg:max-w-[640px] lg:min-w-[380px]">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center border-l border-border bg-surface text-xs text-muted">
                Loading artifact sandbox...
              </div>
            }
          >
            <ArtifactWorkspace
              artifact={activeArtifactDetail.artifact}
              versions={activeArtifactDetail.versions}
              isSaving={saveArtifactVersionMutation.isPending}
              onSaveVersion={async (input) => {
                await saveArtifactVersionMutation.mutateAsync(input);
              }}
              onClose={() => setActiveArtifactId(null)}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
