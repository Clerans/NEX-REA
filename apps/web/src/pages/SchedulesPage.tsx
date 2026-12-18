import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Pause, Play, Plus, Trash2, Zap } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { ScheduleItem, WorkflowDefinitionItem } from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function SchedulesPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [name, setName] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [triggerType, setTriggerType] = useState<
    "CRON" | "DAILY" | "WEEKLY" | "MONTHLY" | "ONE_TIME"
  >("DAILY");
  const [cronExpression, setCronExpression] = useState("0 9 * * *");
  const [timezone, setTimezone] = useState("UTC");

  const workflowsQuery = useQuery({
    queryKey: ["workflows", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ workflows: WorkflowDefinitionItem[] }>(
        `/api/v1/workflows?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const schedulesQuery = useQuery({
    queryKey: ["schedules", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ schedules: ScheduleItem[] }>(
        `/api/v1/schedules?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/schedules", {
        method: "POST",
        body: {
          workspaceId: activeWorkspaceId,
          targetType: "WORKFLOW",
          workflowId: workflowId || workflowsQuery.data?.workflows[0]?.id,
          name,
          triggerType,
          ...(triggerType === "CRON" ? { cronExpression } : {}),
          timezone,
        },
      }),
    onSuccess: () => {
      setName("");
      qc.invalidateQueries({ queryKey: ["schedules", activeWorkspaceId] });
      toast({ title: "Schedule created.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const actionMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "pause" | "resume" | "trigger-now" }) =>
      apiFetch(`/api/v1/schedules/${id}/${action}`, { method: "POST" }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["schedules", activeWorkspaceId] });
      toast({ title: `Schedule ${vars.action} succeeded.`, variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/schedules/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["schedules", activeWorkspaceId] });
      toast({ title: "Schedule deleted.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const workflows = workflowsQuery.data?.workflows ?? [];
  const schedules = schedulesQuery.data?.schedules ?? [];

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="border-b border-border pb-4">
        <h1 className="font-serif text-2xl font-semibold text-foreground">
          Scheduled Workflows
        </h1>
        <p className="text-sm text-muted">
          Timezone-aware recurring triggers with idempotent slot deduplication and permission checks.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="space-y-3 rounded-xl border border-border bg-surface p-4 lg:col-span-4">
          <h2 className="text-sm font-semibold text-foreground">Create Schedule</h2>
          <Input
            placeholder="Schedule name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <select
            value={workflowId || workflows[0]?.id || ""}
            onChange={(e) => setWorkflowId(e.target.value)}
            className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
          >
            <option value="">Select workflow...</option>
            {workflows.map((wf) => (
              <option key={wf.id} value={wf.id}>
                {wf.name}
              </option>
            ))}
          </select>
          <select
            value={triggerType}
            onChange={(e) =>
              setTriggerType(
                e.target.value as "CRON" | "DAILY" | "WEEKLY" | "MONTHLY" | "ONE_TIME",
              )
            }
            className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
          >
            <option value="DAILY">DAILY</option>
            <option value="WEEKLY">WEEKLY</option>
            <option value="MONTHLY">MONTHLY</option>
            <option value="CRON">CRON</option>
            <option value="ONE_TIME">ONE_TIME</option>
          </select>
          {triggerType === "CRON" && (
            <Input
              placeholder="Cron expression (e.g., 0 9 * * *)"
              value={cronExpression}
              onChange={(e) => setCronExpression(e.target.value)}
            />
          )}
          <Input
            placeholder="Timezone (e.g., UTC, America/New_York)"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          />
          <Button
            className="w-full"
            disabled={!name.trim() || workflows.length === 0 || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            <Plus className="h-4 w-4" />
            Create Schedule
          </Button>
        </section>

        <section className="space-y-3 lg:col-span-8">
          {schedules.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-border p-8 text-center">
              <CalendarClock className="mb-2 h-8 w-8 text-muted" />
              <p className="text-sm font-medium text-foreground">No schedules configured</p>
            </div>
          ) : (
            schedules.map((s) => (
              <div
                key={s.id}
                className="rounded-xl border border-border bg-surface p-4 shadow-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">{s.name}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          s.status === "PAUSED"
                            ? "bg-amber-500/15 text-amber-600"
                            : "bg-emerald-500/15 text-emerald-600"
                        }`}
                      >
                        {s.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Workflow: {s.workflow?.name ?? s.workflowId} · {s.triggerType}
                      {s.cronExpression ? ` (${s.cronExpression})` : ""} · {s.timezone}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      Next run: {s.nextRunAt ? new Date(s.nextRunAt).toLocaleString() : "none"}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {s.status === "PAUSED" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => actionMutation.mutate({ id: s.id, action: "resume" })}
                      >
                        <Play className="h-3.5 w-3.5" />
                        Resume
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => actionMutation.mutate({ id: s.id, action: "pause" })}
                      >
                        <Pause className="h-3.5 w-3.5" />
                        Pause
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => actionMutation.mutate({ id: s.id, action: "trigger-now" })}
                    >
                      <Zap className="h-3.5 w-3.5" />
                      Trigger
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteMutation.mutate(s.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-red-500" />
                    </Button>
                  </div>
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
