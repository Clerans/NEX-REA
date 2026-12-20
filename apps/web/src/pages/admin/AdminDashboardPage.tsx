import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { Badge, Card } from "@/components/ui/Badge";

interface DashboardResponse {
  readonly users: { readonly total: number };
  readonly organizations: { readonly active: number };
  readonly workspaces: { readonly total: number };
  readonly subscriptions: { readonly active: number; readonly trialing: number; readonly pastDue: number };
  readonly usage: { readonly billableEvents: number; readonly totalTokens: number; readonly estimatedCostPicoUsd: string };
  readonly operations: {
    readonly activeAgentRuns: number;
    readonly failedWorkflows: number;
    readonly securityAlerts24h: number;
    readonly workerHeartbeat: string | null;
    readonly queues: ReadonlyArray<{
      readonly name: string;
      readonly counts: Record<string, number>;
    }>;
  };
  readonly providerHealth: ReadonlyArray<{
    readonly provider: string;
    readonly healthState: string;
    readonly circuitState: string;
  }>;
}

export function AdminDashboardPage() {
  const query = useQuery({
    queryKey: ["admin-dashboard"],
    queryFn: () => apiFetch<DashboardResponse>("/api/v1/admin/dashboard"),
  });

  if (query.isLoading) {
    return <p className="text-sm text-muted">Loading platform telemetry...</p>;
  }
  const d = query.data;
  if (!d) return <p className="text-sm text-destructive">Dashboard data unavailable.</p>;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="font-serif text-2xl font-semibold">Platform Operations Overview</h1>
        <p className="mt-1 text-xs text-muted">
          Live server-side aggregations across PostgreSQL, Redis, BullMQ, and routing telemetry.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <p className="text-xs text-muted">Registered Users</p>
          <p className="mt-1 text-2xl font-semibold">{d.users.total.toLocaleString()}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">Active Orgs / Workspaces</p>
          <p className="mt-1 text-2xl font-semibold">
            {d.organizations.active} / {d.workspaces.total}
          </p>
        </Card>
        <Card>
          <p className="text-xs text-muted">Subscriptions (Active / Trial / Past-Due)</p>
          <p className="mt-1 text-2xl font-semibold">
            {d.subscriptions.active} / {d.subscriptions.trialing} / {d.subscriptions.pastDue}
          </p>
        </Card>
        <Card>
          <p className="text-xs text-muted">Billable Tokens / Events</p>
          <p className="mt-1 text-2xl font-semibold">{d.usage.totalTokens.toLocaleString()}</p>
          <p className="mt-1 text-[11px] text-muted">{d.usage.billableEvents} events</p>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="space-y-2">
          <h2 className="text-sm font-semibold">Operations &amp; Worker Health</h2>
          <p className="text-xs text-muted">
            Active Agent Runs: <strong className="text-foreground">{d.operations.activeAgentRuns}</strong> ·
            Failed Workflows: <strong className="text-foreground">{d.operations.failedWorkflows}</strong> ·
            Security Alerts (24h): <strong className="text-foreground">{d.operations.securityAlerts24h}</strong>
          </p>
          <p className="text-xs text-muted">
            Document Worker Heartbeat:{" "}
            <span className="font-mono">{d.operations.workerHeartbeat ?? "Unavailable"}</span>
          </p>
          {d.operations.queues.map((q) => (
            <div key={q.name} className="rounded border border-border/70 p-2 text-xs">
              <span className="font-mono font-medium">{q.name}</span>:{" "}
              {Object.entries(q.counts)
                .map(([k, v]) => `${k}=${v}`)
                .join(" · ")}
            </div>
          ))}
        </Card>

        <Card className="space-y-2">
          <h2 className="text-sm font-semibold">Provider Availability</h2>
          <div className="grid grid-cols-2 gap-2">
            {d.providerHealth.map((p) => (
              <div key={p.provider} className="flex items-center justify-between rounded border border-border/70 px-2.5 py-2 text-xs">
                <span className="font-mono uppercase">{p.provider}</span>
                <Badge variant={p.healthState === "UNAVAILABLE" ? "destructive" : "default"}>
                  {p.healthState}
                </Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
