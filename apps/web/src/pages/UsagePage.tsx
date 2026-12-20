import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BarChart3, CheckCircle2, Coins, Hash, Layers, RefreshCw } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { UsageResponse } from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";

interface WorkspaceUsageSummaryResponse {
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly byResourceType: ReadonlyArray<{
    readonly resourceType: string;
    readonly eventCount: number;
    readonly totalQuantity: string;
    readonly estimatedCostPicoUsd: string;
    readonly actualCostPicoUsd: string | null;
  }>;
  readonly organizationQuotas: {
    readonly period: { readonly start: string; readonly end: string };
    readonly quotas: ReadonlyArray<{
      readonly resourceType: string;
      readonly allowed: boolean;
      readonly hardLimit: string | null;
      readonly used: string;
      readonly reserved: string;
      readonly remaining: string | null;
      readonly utilizationPercent: number;
      readonly softWarningTriggered: boolean;
      readonly reason?: string;
    }>;
  } | null;
}

interface ReconcileResponse {
  readonly run: {
    readonly id: string;
    readonly status: string;
    readonly discrepancyCount: number;
  };
  readonly result: {
    readonly matched: boolean;
    readonly eventTotalQuantity: string;
    readonly aggregateTotalQuantity: string;
    readonly discrepancies: ReadonlyArray<{
      readonly resourceType: string;
      readonly eventQuantity: string;
      readonly aggregateQuantity: string;
      readonly delta: string;
    }>;
  };
}

export function UsagePage() {
  const { activeWorkspaceId, activeWorkspace } = useAuth();
  const queryClient = useQueryClient();
  const [reconcileResult, setReconcileResult] = useState<ReconcileResponse | null>(null);
  const [reconcileError, setReconcileError] = useState<string | null>(null);

  const usageQuery = useQuery({
    queryKey: ["usage", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () => apiFetch<UsageResponse>(`/api/v1/workspaces/${activeWorkspaceId}/usage`),
  });

  const summaryQuery = useQuery({
    queryKey: ["usage-summary", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<WorkspaceUsageSummaryResponse>(`/api/v1/workspaces/${activeWorkspaceId}/usage/summary`),
  });

  const orgId = summaryQuery.data?.organizationId ?? null;

  const reconcileMutation = useMutation({
    mutationFn: () =>
      apiFetch<ReconcileResponse>(`/api/v1/organizations/${orgId}/usage/reconcile`, {
        method: "POST",
      }),
    onSuccess: (res) => {
      setReconcileError(null);
      setReconcileResult(res);
      void queryClient.invalidateQueries({ queryKey: ["usage-summary", activeWorkspaceId] });
    },
    onError: (err: Error) => {
      setReconcileError(err.message);
    },
  });

  const data = usageQuery.data;
  const summaryData = summaryQuery.data;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
              Usage &amp; Cost Metering
            </h1>
            <p className="mt-1 text-sm text-muted">
              Unified usage ledger, quota enforcement, and fixed-precision BigInt pico-USD metering for{" "}
              <span className="font-medium text-foreground">{activeWorkspace?.name}</span>.
            </p>
          </div>
          {orgId && (
            <button
              type="button"
              onClick={() => reconcileMutation.mutate()}
              disabled={reconcileMutation.isPending}
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted/20 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${reconcileMutation.isPending ? "animate-spin" : ""}`}
              />
              Reconcile Ledger
            </button>
          )}
        </div>

        {reconcileError && (
          <Card className="border-red-500/40 bg-red-500/10 text-xs text-red-400">
            Reconciliation failed: {reconcileError}
          </Card>
        )}

        {reconcileResult && (
          <Card className="flex items-center justify-between gap-3 border-emerald-500/30 bg-emerald-500/5 text-xs">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              <span>
                Ledger reconciliation complete: {reconcileResult.result.discrepancies.length}{" "}
                discrepancy(ies) detected (events={reconcileResult.result.eventTotalQuantity},
                aggregates={reconcileResult.result.aggregateTotalQuantity}).
              </span>
            </div>
            <Badge>{reconcileResult.result.matched ? "Balanced" : "Discrepancy Found"}</Badge>
          </Card>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <div className="flex items-center gap-2 text-xs text-muted">
              <Hash className="h-3.5 w-3.5 text-accent" />
              Total Requests
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-foreground">
              {data?.summary.totalRequests ?? 0}
            </p>
          </Card>
          <Card>
            <div className="flex items-center gap-2 text-xs text-muted">
              <Layers className="h-3.5 w-3.5 text-accent" />
              Input Tokens
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-foreground">
              {(data?.summary.totalInputTokens ?? 0).toLocaleString()}
            </p>
          </Card>
          <Card>
            <div className="flex items-center gap-2 text-xs text-muted">
              <BarChart3 className="h-3.5 w-3.5 text-accent" />
              Output Tokens
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-foreground">
              {(data?.summary.totalOutputTokens ?? 0).toLocaleString()}
            </p>
          </Card>
          <Card>
            <div className="flex items-center gap-2 text-xs text-muted">
              <Coins className="h-3.5 w-3.5 text-accent" />
              Estimated Cost (USD)
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-foreground">
              ${data?.summary.totalEstimatedUsd ?? "0.000000"}
            </p>
          </Card>
        </div>

        <Card className="space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Recent Immutable Billing Records</h2>
          {(data?.recentBillingRecords ?? []).length === 0 ? (
            <p className="text-xs text-muted">No completed metered generations yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-muted">
                    <th className="py-2 pr-3 font-medium">Timestamp</th>
                    <th className="py-2 pr-3 font-medium">Provider / Model</th>
                    <th className="py-2 pr-3 font-medium">Input</th>
                    <th className="py-2 pr-3 font-medium">Output</th>
                    <th className="py-2 pr-3 font-medium">Cached</th>
                    <th className="py-2 font-medium">Cost (USD)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {data?.recentBillingRecords.map((rec) => (
                    <tr key={rec.id}>
                      <td className="py-2 pr-3 text-muted">
                        {new Date(rec.recordedAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge>{rec.providerSlug}</Badge>{" "}
                        <span className="font-mono text-[11px]">{rec.modelId}</span>
                      </td>
                      <td className="py-2 pr-3 font-mono">{rec.inputTokens.toLocaleString()}</td>
                      <td className="py-2 pr-3 font-mono">{rec.outputTokens.toLocaleString()}</td>
                      <td className="py-2 pr-3 font-mono">{rec.cachedTokens.toLocaleString()}</td>
                      <td className="py-2 font-mono font-medium">${rec.estimatedCostUsd}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {summaryData?.organizationQuotas && (
          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">Organization Quota Utilization</h2>
              <span className="text-xs text-muted">
                Period: {new Date(summaryData.organizationQuotas.period.start).toLocaleDateString()} –{" "}
                {new Date(summaryData.organizationQuotas.period.end).toLocaleDateString()}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {summaryData.organizationQuotas.quotas.map((q) => {
                const pct = Math.min(100, Math.max(0, q.utilizationPercent));
                const isBlocked = !q.allowed;
                return (
                  <div
                    key={q.resourceType}
                    className="rounded-lg border border-border/70 bg-background/60 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-foreground">{q.resourceType}</span>
                      {isBlocked ? (
                        <Badge className="bg-red-500/15 text-red-400">Blocked / Limit</Badge>
                      ) : q.softWarningTriggered ? (
                        <Badge className="bg-amber-500/15 text-amber-400">
                          <AlertTriangle className="mr-1 inline h-3 w-3" />
                          {pct}%
                        </Badge>
                      ) : (
                        <Badge>{q.hardLimit ? `${pct}%` : "Unlimited"}</Badge>
                      )}
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted/30">
                      <div
                        className={`h-full rounded-full ${
                          isBlocked
                            ? "bg-red-500"
                            : q.softWarningTriggered
                              ? "bg-amber-500"
                              : "bg-accent"
                        }`}
                        style={{ width: `${q.hardLimit ? pct : 0}%` }}
                      />
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-muted">
                      <span>Used: {q.used}</span>
                      <span>Reserved: {q.reserved}</span>
                      <span>Limit: {q.hardLimit ?? "∞"}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        )}

        {summaryData && summaryData.byResourceType.length > 0 && (
          <Card>
            <h2 className="mb-3 text-sm font-semibold text-foreground">
              Canonical Usage Events by Resource Type
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted">
                    <th className="py-2 pr-3 font-medium">Resource Type</th>
                    <th className="py-2 pr-3 font-medium">Events</th>
                    <th className="py-2 pr-3 font-medium">Total Quantity</th>
                    <th className="py-2 pr-3 font-medium">Estimated (pico-USD)</th>
                    <th className="py-2 font-medium">Provider-Reported (pico-USD)</th>
                  </tr>
                </thead>
                <tbody>
                  {summaryData.byResourceType.map((row) => (
                    <tr key={row.resourceType} className="border-b border-border/50">
                      <td className="py-2 pr-3 font-mono font-medium">{row.resourceType}</td>
                      <td className="py-2 pr-3 font-mono">{row.eventCount.toLocaleString()}</td>
                      <td className="py-2 pr-3 font-mono">{row.totalQuantity}</td>
                      <td className="py-2 pr-3 font-mono">{row.estimatedCostPicoUsd}</td>
                      <td className="py-2 font-mono text-muted">
                        {row.actualCostPicoUsd ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
