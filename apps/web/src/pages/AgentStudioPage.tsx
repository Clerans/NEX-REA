import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  Bot,
  CheckCircle2,
  Clock,
  GitBranch,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  XCircle,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { AgentProfileItem, AgentRunItem, MultiAgentTaskItem } from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";

interface MultiAgentRunDetail {
  readonly run: AgentRunItem & {
    readonly supervisorPlanJson?: {
      readonly steps?: ReadonlyArray<{
        readonly title: string;
        readonly specialistSlug: string;
        readonly objective: string;
      }>;
    } | null;
    readonly tasks?: readonly MultiAgentTaskItem[];
    readonly childRuns?: readonly AgentRunItem[];
  };
}

export function AgentStudioPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [objective, setObjective] = useState("");
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([
    "research-agent",
    "documentation-agent",
  ]);
  const [maxDepth, setMaxDepth] = useState(2);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const profilesQuery = useQuery({
    queryKey: ["agent-profiles", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ profiles: AgentProfileItem[] }>(
        `/api/v1/agent-profiles?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const runsQuery = useQuery({
    queryKey: ["agent-runs", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ runs: AgentRunItem[] }>(
        `/api/v1/agent-runs?workspaceId=${activeWorkspaceId}`,
      ),
    refetchInterval: 4000,
  });

  const detailQuery = useQuery({
    queryKey: ["multi-agent-run", selectedRunId],
    enabled: Boolean(selectedRunId),
    queryFn: () => apiFetch<MultiAgentRunDetail>(`/api/v1/agent-runs/${selectedRunId}`),
    refetchInterval: 3000,
  });

  const startMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ run: AgentRunItem & { tasks?: MultiAgentTaskItem[] } }>(
        "/api/v1/agent-runs",
        {
          method: "POST",
          body: {
            workspaceId: activeWorkspaceId,
            taskPrompt: objective,
            delegateToProfiles: selectedSlugs,
            maxDepth: Math.min(2, maxDepth),
          },
        },
      ),
    onSuccess: (data) => {
      setObjective("");
      setSelectedRunId(data.run.id);
      qc.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
      toast({ title: "Multi-agent supervisor run started.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const controlMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "pause" | "resume" | "cancel" }) =>
      apiFetch(`/api/v1/agent-runs/${id}/${action}`, { method: "POST" }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
      qc.invalidateQueries({ queryKey: ["multi-agent-run", vars.id] });
      toast({ title: `Run ${vars.action} executed.`, variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const toggleSlug = (slug: string) => {
    setSelectedSlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
    );
  };

  const profiles = (profilesQuery.data?.profiles ?? []).filter((p) => p.enabled);
  const runs = runsQuery.data?.runs ?? [];
  const activeRun = detailQuery.data?.run;

  const statusBadge = (status: string) => {
    if (status === "COMPLETED" || status === "SUCCEEDED")
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
    if (status === "FAILED" || status === "CANCELLED" || status === "BUDGET_EXCEEDED")
      return "bg-red-500/15 text-red-600 dark:text-red-400";
    if (status === "WAITING_FOR_APPROVAL" || status === "PAUSED")
      return "bg-amber-500/15 text-amber-600 dark:text-amber-400";
    return "bg-accent/15 text-accent";
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="font-serif text-2xl font-semibold text-foreground">
            Multi-Agent Studio
          </h1>
          <p className="text-sm text-muted">
            Supervisor orchestration with specialist delegation, shared budgets, and human-in-the-loop controls.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/agent-profiles">
            <Button variant="outline" size="sm">
              <Bot className="h-4 w-4" />
              Manage Profiles
            </Button>
          </Link>
          <Link to="/approvals">
            <Button variant="outline" size="sm">
              <ShieldAlert className="h-4 w-4" />
              Approvals
            </Button>
          </Link>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Launch Supervisor Run & Recent Runs */}
        <div className="space-y-6 lg:col-span-5">
          <section className="rounded-xl border border-border bg-surface p-4 shadow-xs">
            <h2 className="mb-3 text-sm font-semibold text-foreground">
              Launch Multi-Agent Task
            </h2>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted">
                  Objective
                </label>
                <Textarea
                  rows={3}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="Describe a multi-step objective (e.g., Research current architecture risks and draft a mitigation summary)..."
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted">
                  Specialist Agents ({selectedSlugs.length} selected)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {profiles.map((p) => {
                    const active = selectedSlugs.includes(p.slug);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => toggleSlug(p.slug)}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                          active
                            ? "border-accent bg-accent/15 text-accent"
                            : "border-border bg-surface-muted text-muted hover:text-foreground"
                        }`}
                      >
                        {p.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <label className="text-xs font-medium text-muted">
                  Max Delegation Depth
                </label>
                <Input
                  type="number"
                  min={1}
                  max={3}
                  value={maxDepth}
                  onChange={(e) => setMaxDepth(Number(e.target.value) || 2)}
                  className="h-8 w-20 text-xs"
                />
              </div>

              <Button
                className="w-full"
                disabled={!objective.trim() || selectedSlugs.length === 0 || startMutation.isPending}
                onClick={() => startMutation.mutate()}
              >
                <Play className="h-4 w-4" />
                {startMutation.isPending ? "Starting Supervisor..." : "Start Supervisor Run"}
              </Button>
            </div>
          </section>

          <section className="rounded-xl border border-border bg-surface p-4 shadow-xs">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">Recent Runs</h2>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => runsQuery.refetch()}
                aria-label="Refresh runs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>
            {runs.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted">No agent runs yet.</p>
            ) : (
              <ul className="space-y-2">
                {runs.slice(0, 12).map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedRunId(r.id)}
                      className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                        selectedRunId === r.id
                          ? "border-accent bg-accent/5"
                          : "border-border hover:bg-surface-muted/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {r.taskPrompt}
                        </span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusBadge(
                            r.status,
                          )}`}
                        >
                          {r.status}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-muted">
                        Step {r.currentStep} · {new Date(r.createdAt).toLocaleString()}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Right: Run Detail, Delegation Tree & Shared Budget */}
        <div className="lg:col-span-7">
          {!activeRun ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface/40 p-8 text-center">
              <GitBranch className="mb-2 h-8 w-8 text-muted" />
              <p className="text-sm font-medium text-foreground">
                Select or launch a multi-agent run
              </p>
              <p className="mt-1 text-xs text-muted">
                Inspect supervisor plans, specialist subtasks, shared budgets, and pause/cancel controls.
              </p>
            </div>
          ) : (
            <div className="space-y-4 rounded-xl border border-border bg-surface p-5 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <span
                    className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadge(
                      activeRun.status,
                    )}`}
                  >
                    {activeRun.status}
                  </span>
                  <h2 className="mt-2 text-base font-semibold text-foreground">
                    {activeRun.taskPrompt}
                  </h2>
                </div>
                <div className="flex items-center gap-1.5">
                  {activeRun.status !== "PAUSED" &&
                    !["COMPLETED", "FAILED", "CANCELLED"].includes(activeRun.status) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          controlMutation.mutate({ id: activeRun.id, action: "pause" })
                        }
                      >
                        <Pause className="h-3.5 w-3.5" />
                        Pause
                      </Button>
                    )}
                  {activeRun.status === "PAUSED" && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        controlMutation.mutate({ id: activeRun.id, action: "resume" })
                      }
                    >
                      <Play className="h-3.5 w-3.5" />
                      Resume
                    </Button>
                  )}
                  {!["COMPLETED", "FAILED", "CANCELLED"].includes(activeRun.status) && (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() =>
                        controlMutation.mutate({ id: activeRun.id, action: "cancel" })
                      }
                    >
                      <Square className="h-3.5 w-3.5" />
                      Cancel
                    </Button>
                  )}
                </div>
              </div>

              {activeRun.budget && (
                <div className="grid grid-cols-3 gap-3 rounded-lg bg-surface-muted/50 p-3 text-xs">
                  <div>
                    <span className="text-muted">Steps</span>
                    <p className="font-semibold text-foreground">
                      {activeRun.budget.usedSteps} / {activeRun.budget.maxSteps}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted">Tool Calls</span>
                    <p className="font-semibold text-foreground">
                      {activeRun.budget.usedToolCalls} / {activeRun.budget.maxToolCalls}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted">Model Calls</span>
                    <p className="font-semibold text-foreground">
                      {activeRun.budget.usedModelCalls} / {activeRun.budget.maxModelCalls}
                    </p>
                  </div>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Delegated Subtasks
                </h3>
                {!activeRun.tasks || activeRun.tasks.length === 0 ? (
                  <p className="text-xs text-muted">No subtasks recorded for this run.</p>
                ) : (
                  <ul className="space-y-2">
                    {activeRun.tasks.map((t) => (
                      <li
                        key={t.id}
                        className="rounded-lg border border-border bg-surface-muted/30 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {t.status === "COMPLETED" ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                            ) : t.status === "FAILED" || t.status === "CANCELLED" ? (
                              <XCircle className="h-4 w-4 text-red-500" />
                            ) : (
                              <Clock className="h-4 w-4 text-accent" />
                            )}
                            <span className="text-xs font-semibold text-foreground">
                              {t.title}
                            </span>
                            <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-muted">
                              {t.profileSlug ?? "specialist"}
                            </span>
                          </div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusBadge(
                              t.status,
                            )}`}
                          >
                            {t.status}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-muted">{t.objective}</p>
                        {t.resultSummary && (
                          <p className="mt-2 rounded bg-surface p-2 text-xs text-foreground">
                            {t.resultSummary}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {activeRun.finalResponse && (
                <div className="rounded-lg border border-border bg-surface-muted/40 p-3">
                  <h3 className="mb-1 text-xs font-semibold text-foreground">
                    Supervisor Final Response
                  </h3>
                  <p className="whitespace-pre-wrap text-xs text-foreground">
                    {activeRun.finalResponse}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
