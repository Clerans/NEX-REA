import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  ShieldAlert,
  Square,
  Wrench,
  XCircle,
} from "lucide-react";
import { apiFetch, ApiError, refreshSessionOnce } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { SseFrameParser } from "@/lib/sse";
import { useToast } from "@/lib/toast";
import type {
  AgentMetricsSummary,
  AgentRunItem,
  ModelCatalogItem,
  ProjectItem,
  ToolApprovalItem,
} from "@/lib/types";
import { ModelSelector, type SelectedModelConfig } from "@/components/ModelSelector";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";

const MarkdownRenderer = lazy(() =>
  import("@/components/MarkdownRenderer").then((m) => ({ default: m.MarkdownRenderer })),
);

interface TimelineEntry {
  readonly seq: number;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
}

export function AgentsPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [taskPrompt, setTaskPrompt] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [maxSteps, setMaxSteps] = useState(8);
  const [maxToolCalls, setMaxToolCalls] = useState(12);
  const [modelConfig, setModelConfig] = useState<SelectedModelConfig>({
    mode: "auto",
    strategy: "balanced",
  });
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const sseAbortRef = useRef<AbortController | null>(null);

  const modelsQuery = useQuery({
    queryKey: ["models", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ models: ModelCatalogItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/models`),
  });

  const projectsQuery = useQuery({
    queryKey: ["projects", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ projects: ProjectItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/projects`),
  });

  const runsQuery = useQuery({
    queryKey: ["agent-runs", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ runs: AgentRunItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/agents/runs`),
    refetchInterval: activeRunId ? 3_000 : false,
  });

  const metricsQuery = useQuery({
    queryKey: ["agent-metrics", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ metrics: AgentMetricsSummary }>(`/api/v1/workspaces/${activeWorkspaceId}/agents/metrics`),
  });

  const detailQuery = useQuery({
    queryKey: ["agent-run-detail", activeRunId],
    enabled: Boolean(activeRunId),
    queryFn: () =>
      apiFetch<{
        run: AgentRunItem;
        approvals: ToolApprovalItem[];
      }>(`/api/v1/agents/runs/${activeRunId}`),
    refetchInterval: activeRunId ? 2_500 : false,
  });

  // Subscribe to SSE stream for active run with Last-Event-ID replay support
  useEffect(() => {
    if (!activeRunId) return;
    sseAbortRef.current?.abort();
    const ac = new AbortController();
    sseAbortRef.current = ac;
    setTimeline([]);

    const connectSse = async () => {
      const parser = new SseFrameParser(0);
      const execFetch = () =>
        fetch(`/api/v1/agents/runs/${activeRunId}/events`, {
          method: "GET",
          credentials: "include",
          signal: ac.signal,
        });

      let res = await execFetch();
      if (res.status === 401 && (await refreshSessionOnce())) {
        res = await execFetch();
      }
      if (!res.ok || !res.body) return;

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const frames = parser.push(decoder.decode(value, { stream: true }));
        if (frames.length > 0) {
          setTimeline((prev) => [
            ...prev,
            ...frames.map((f) => ({ seq: f.seq, eventType: f.event, payload: f.payload })),
          ]);
          void queryClient.invalidateQueries({ queryKey: ["agent-run-detail", activeRunId] });
          void queryClient.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
          void queryClient.invalidateQueries({ queryKey: ["agent-metrics", activeWorkspaceId] });
          void queryClient.invalidateQueries({ queryKey: ["approvals", activeWorkspaceId] });
        }
      }
    };

    void connectSse().catch(() => undefined);
    return () => {
      ac.abort();
    };
  }, [activeRunId, activeWorkspaceId, queryClient]);

  const startMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ run: AgentRunItem }>(`/api/v1/workspaces/${activeWorkspaceId}/agents/runs`, {
        method: "POST",
        body: {
          taskPrompt: taskPrompt.trim(),
          ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
          mode: modelConfig.mode,
          ...(modelConfig.mode === "manual" && modelConfig.provider
            ? { provider: modelConfig.provider, modelId: modelConfig.model }
            : {}),
          budgets: {
            maxSteps,
            maxToolCalls,
          },
        },
      }),
    onSuccess: (data) => {
      setTaskPrompt("");
      setActiveRunId(data.run.id);
      void queryClient.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
      toast({ title: "Bounded agent execution started", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Agent launch failed",
        description: err instanceof ApiError ? err.message : "Routing or validation error",
        variant: "error",
      });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/agents/runs/${id}/cancel`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["agent-run-detail", activeRunId] });
      void queryClient.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
      toast({ title: "Agent execution cancelled", variant: "info" });
    },
  });

  const decideApprovalMutation = useMutation({
    mutationFn: (p: { approvalId: string; decision: "approve" | "reject" }) =>
      apiFetch(`/api/v1/approvals/${p.approvalId}/${p.decision}`, {
        method: "POST",
        body: {
          autoResume: true,
          mode: modelConfig.mode,
          ...(modelConfig.mode === "manual" && modelConfig.provider
            ? { provider: modelConfig.provider, modelId: modelConfig.model }
            : {}),
        },
      }),
    onSuccess: (_d, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["agent-run-detail", activeRunId] });
      void queryClient.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["approvals", activeWorkspaceId] });
      toast({
        title: vars.decision === "approve" ? "Approved & resuming agent" : "Action rejected",
        variant: vars.decision === "approve" ? "success" : "info",
      });
    },
    onError: (err) => {
      toast({
        title: "Approval error",
        description: err instanceof ApiError ? err.message : "Integrity or expiry check failed",
        variant: "error",
      });
    },
  });

  const activeRun = detailQuery.data?.run;
  const activeApprovals = detailQuery.data?.approvals ?? [];
  const metrics = metricsQuery.data?.metrics;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-xl font-semibold text-foreground">Agent Orchestrator</h1>
            <p className="text-xs text-muted">
              Bounded multi-step execution over policy-authorized tools and human approvals.
            </p>
          </div>
          {metrics && (
            <div className="flex flex-wrap gap-2 text-[11px]">
              <Badge>{metrics.agents.totalRuns} runs</Badge>
              <Badge variant="success">{metrics.agents.successfulRuns} completed</Badge>
              <Badge variant="accent">{metrics.tools.executionCount} tool calls</Badge>
              <Badge variant={metrics.mcp.connectedServers > 0 ? "success" : "default"}>
                {metrics.mcp.connectedServers} MCP active
              </Badge>
            </div>
          )}
        </div>

        {/* Task Composer */}
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Bot className="h-4 w-4 text-accent" />
              New Bounded Agent Task
            </div>
            <ModelSelector
              models={modelsQuery.data?.models ?? []}
              value={modelConfig}
              onChange={setModelConfig}
            />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!taskPrompt.trim()) return;
              startMutation.mutate();
            }}
            className="space-y-3"
          >
            <Textarea
              rows={3}
              aria-label="Agent task prompt"
              value={taskPrompt}
              onChange={(e) => setTaskPrompt(e.target.value)}
              placeholder="Describe the task. Example: Search project documents for security controls and summarize findings..."
            />

            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label htmlFor="agent-project-select" className="mb-1 block text-[11px] text-muted">
                    Project Context (Optional)
                  </label>
                  <select
                    id="agent-project-select"
                    value={selectedProjectId}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    className="h-8 rounded-lg border border-border bg-surface px-2.5 text-xs"
                  >
                    <option value="">Workspace-wide</option>
                    {(projectsQuery.data?.projects ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="agent-max-steps" className="mb-1 block text-[11px] text-muted">
                    Max Steps
                  </label>
                  <Input
                    id="agent-max-steps"
                    type="number"
                    min={1}
                    max={20}
                    value={maxSteps}
                    onChange={(e) => setMaxSteps(Number(e.target.value) || 8)}
                    className="h-8 w-20 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="agent-max-tools" className="mb-1 block text-[11px] text-muted">
                    Max Tool Calls
                  </label>
                  <Input
                    id="agent-max-tools"
                    type="number"
                    min={1}
                    max={30}
                    value={maxToolCalls}
                    onChange={(e) => setMaxToolCalls(Number(e.target.value) || 12)}
                    className="h-8 w-24 text-xs"
                  />
                </div>
              </div>

              <Button type="submit" disabled={startMutation.isPending || !taskPrompt.trim()}>
                <Play className="h-3.5 w-3.5" />
                {startMutation.isPending ? "Starting..." : "Run Agent Task"}
              </Button>
            </div>
          </form>
        </Card>

        {/* Split Layout: Execution Timeline & Run History */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Active Run Timeline + Output */}
          <div className="space-y-4 lg:col-span-2">
            {activeRun ? (
              <Card className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-serif text-sm font-semibold text-foreground">
                        Run Timeline
                      </span>
                      <Badge
                        variant={
                          activeRun.status === "COMPLETED"
                            ? "success"
                            : activeRun.status === "WAITING_FOR_APPROVAL"
                              ? "warning"
                              : ["FAILED", "CANCELLED", "TIMED_OUT", "BUDGET_EXCEEDED"].includes(activeRun.status)
                                ? "destructive"
                                : "accent"
                        }
                      >
                        {activeRun.status}
                      </Badge>
                      {activeRun.budget && (
                        <span className="text-[11px] text-muted">
                          Steps {activeRun.budget.usedSteps}/{activeRun.budget.maxSteps} · Tools{" "}
                          {activeRun.budget.usedToolCalls}/{activeRun.budget.maxToolCalls}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted">{activeRun.taskPrompt}</p>
                  </div>

                  {["CREATED", "PLANNING", "RUNNING", "WAITING_FOR_APPROVAL", "WAITING_FOR_TOOL"].includes(
                    activeRun.status,
                  ) && (
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => cancelMutation.mutate(activeRun.id)}
                      disabled={cancelMutation.isPending}
                    >
                      <Square className="h-3.5 w-3.5" />
                      Cancel Run
                    </Button>
                  )}
                </div>

                {/* Inline Pending Approval Banner */}
                {activeApprovals
                  .filter((a) => a.status === "PENDING")
                  .map((app) => (
                    <div
                      key={app.id}
                      className="space-y-2.5 rounded-xl border border-warning/50 bg-warning/10 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-semibold text-foreground">
                          <ShieldAlert className="h-4 w-4 text-warning" />
                          Approval Required: {app.toolName}
                        </span>
                        <Badge variant="destructive">{app.riskLevel}</Badge>
                      </div>
                      <p className="text-muted">{app.expectedImpact}</p>
                      <pre className="overflow-x-auto rounded bg-surface p-2 font-mono text-[11px] text-foreground">
                        {JSON.stringify(app.argumentsJson, null, 2)}
                      </pre>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          disabled={decideApprovalMutation.isPending}
                          onClick={() =>
                            decideApprovalMutation.mutate({ approvalId: app.id, decision: "approve" })
                          }
                        >
                          Approve &amp; Resume
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={decideApprovalMutation.isPending}
                          onClick={() =>
                            decideApprovalMutation.mutate({ approvalId: app.id, decision: "reject" })
                          }
                        >
                          Reject
                        </Button>
                      </div>
                    </div>
                  ))}

                {/* Chronological Events */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    Execution Events
                  </p>
                  {timeline.length === 0 ? (
                    <p className="text-xs text-muted">Connecting event stream...</p>
                  ) : (
                    <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1 text-xs">
                      {timeline.map((ev) => (
                        <li
                          key={ev.seq}
                          className="flex items-start gap-2 rounded-lg border border-border bg-surface-muted/30 px-2.5 py-1.5"
                        >
                          {ev.eventType.includes("completed") || ev.eventType === "run.completed" ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                          ) : ev.eventType.includes("failed") ? (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                          ) : ev.eventType.includes("tool") ? (
                            <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                          ) : ev.eventType.includes("approval") ? (
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                          ) : (
                            <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                          )}
                          <div className="min-w-0 flex-1">
                            <span className="font-mono text-[11px] font-medium text-foreground">
                              #{ev.seq} {ev.eventType}
                            </span>
                            {typeof ev.payload.toolName === "string" && (
                              <span className="ml-2 text-muted">tool={ev.payload.toolName}</span>
                            )}
                            {typeof ev.payload.status === "string" && (
                              <span className="ml-2 text-muted">[{ev.payload.status}]</span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {activeRun.errorMessage && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                    {activeRun.errorCode}: {activeRun.errorMessage}
                  </div>
                )}

                {activeRun.finalResponse && (
                  <div className="rounded-xl border border-border bg-surface p-3.5">
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                      Final Response
                    </p>
                    <Suspense fallback={<p className="text-xs whitespace-pre-wrap">{activeRun.finalResponse}</p>}>
                      <MarkdownRenderer content={activeRun.finalResponse} />
                    </Suspense>
                  </div>
                )}
              </Card>
            ) : (
              <Card>
                <p className="text-xs text-muted">
                  Launch a bounded agent task or select a run from Execution History to inspect live steps.
                </p>
              </Card>
            )}
          </div>

          {/* Execution History */}
          <Card className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Clock className="h-4 w-4 text-accent" />
              Execution History
            </h2>
            {runsQuery.isLoading ? (
              <div className="flex items-center gap-2 text-xs text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading runs...
              </div>
            ) : (runsQuery.data?.runs ?? []).length === 0 ? (
              <p className="text-xs text-muted">No agent runs recorded in this workspace.</p>
            ) : (
              <ul className="space-y-2">
                {(runsQuery.data?.runs ?? []).map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => setActiveRunId(r.id)}
                      className={`w-full rounded-xl border p-2.5 text-left text-xs transition-colors cursor-pointer ${
                        activeRunId === r.id
                          ? "border-accent bg-accent/10"
                          : "border-border bg-surface hover:bg-surface-muted/40"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <Badge
                          variant={
                            r.status === "COMPLETED"
                              ? "success"
                              : r.status === "WAITING_FOR_APPROVAL"
                                ? "warning"
                                : "default"
                          }
                        >
                          {r.status}
                        </Badge>
                        <span className="text-[10px] text-muted">
                          {new Date(r.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="line-clamp-2 font-medium text-foreground">{r.taskPrompt}</p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
