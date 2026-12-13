import { useQuery } from "@tanstack/react-query";
import { BarChart3, Coins, Hash, Layers } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { UsageResponse } from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";

export function UsagePage() {
  const { activeWorkspaceId, activeWorkspace } = useAuth();

  const usageQuery = useQuery({
    queryKey: ["usage", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () => apiFetch<UsageResponse>(`/api/v1/workspaces/${activeWorkspaceId}/usage`),
  });

  const data = usageQuery.data;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
            Usage &amp; Cost Metering
          </h1>
          <p className="mt-1 text-sm text-muted">
            Fixed-precision BigInt pico-USD billing ledger for{" "}
            <span className="font-medium text-foreground">{activeWorkspace?.name}</span>.
          </p>
        </div>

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
      </div>
    </div>
  );
}
