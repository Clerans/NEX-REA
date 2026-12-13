import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ShieldCheck, X } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { ToolApprovalItem } from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function ApprovalsPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [filterStatus, setFilterStatus] = useState<string>("PENDING");
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const approvalsQuery = useQuery({
    queryKey: ["approvals", activeWorkspaceId, filterStatus],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () => {
      const qs = filterStatus ? `?status=${encodeURIComponent(filterStatus)}` : "";
      return apiFetch<{ approvals: ToolApprovalItem[] }>(
        `/api/v1/workspaces/${activeWorkspaceId}/approvals${qs}`,
      );
    },
  });

  const decideMutation = useMutation({
    mutationFn: (params: { id: string; decision: "approve" | "reject"; reason?: string }) =>
      apiFetch(`/api/v1/approvals/${params.id}/${params.decision}`, {
        method: "POST",
        body: {
          autoResume: true,
          ...(params.reason ? { reason: params.reason } : {}),
        },
      }),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["approvals", activeWorkspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["agent-runs", activeWorkspaceId] });
      toast({
        title: vars.decision === "approve" ? "Action approved & agent resumed" : "Action rejected",
        variant: vars.decision === "approve" ? "success" : "info",
      });
    },
    onError: (err) => {
      toast({
        title: "Approval decision failed",
        description: err instanceof ApiError ? err.message : "Integrity or expiration check failed",
        variant: "error",
      });
    },
  });

  const approvals = approvalsQuery.data?.approvals ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-xl font-semibold text-foreground">Human Approvals</h1>
            <p className="text-xs text-muted">
              Every sensitive tool invocation is cryptographically bound to exact validated arguments.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {["PENDING", "APPROVED", "REJECTED", "EXPIRED", ""].map((st) => (
              <Button
                key={st || "ALL"}
                size="sm"
                variant={filterStatus === st ? "default" : "outline"}
                onClick={() => setFilterStatus(st)}
              >
                {st || "ALL"}
              </Button>
            ))}
          </div>
        </div>

        {approvalsQuery.isLoading ? (
          <p className="text-xs text-muted">Loading approvals...</p>
        ) : approvals.length === 0 ? (
          <Card>
            <p className="flex items-center gap-2 text-xs text-muted">
              <ShieldCheck className="h-4 w-4 text-accent" />
              No {filterStatus.toLowerCase() || "recorded"} approval requests in this workspace.
            </p>
          </Card>
        ) : (
          <div className="space-y-3">
            {approvals.map((app) => (
              <Card key={app.id} className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-foreground">{app.toolName}</span>
                      <Badge variant={app.riskLevel === "CRITICAL" || app.riskLevel === "HIGH" ? "destructive" : "warning"}>
                        {app.riskLevel}
                      </Badge>
                      <Badge
                        variant={
                          app.status === "APPROVED"
                            ? "success"
                            : app.status === "REJECTED" || app.status === "EXPIRED"
                              ? "destructive"
                              : "warning"
                        }
                      >
                        {app.status}
                      </Badge>
                    </div>
                    <p className="text-xs font-medium text-foreground">{app.actionSummary}</p>
                    <p className="text-[11px] text-muted">Expected Impact: {app.expectedImpact}</p>
                    <p className="font-mono text-[10px] text-muted">
                      SHA-256 Binding: {app.requestHash.slice(0, 16)}… · Policy v{app.policyVersion} · Expires{" "}
                      {new Date(app.expiresAt).toLocaleString()}
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-surface-muted/40 p-2.5">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Exact Validated Arguments
                  </p>
                  <pre className="overflow-x-auto font-mono text-[11px] text-foreground">
                    {JSON.stringify(app.argumentsJson, null, 2)}
                  </pre>
                </div>

                {app.status === "PENDING" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={reasons[app.id] ?? ""}
                      onChange={(e) => setReasons((prev) => ({ ...prev, [app.id]: e.target.value }))}
                      placeholder="Optional audit note / rejection reason..."
                      className="h-8 flex-1 text-xs"
                    />
                    <Button
                      size="sm"
                      disabled={decideMutation.isPending}
                      onClick={() =>
                        decideMutation.mutate({
                          id: app.id,
                          decision: "approve",
                          ...(reasons[app.id] ? { reason: reasons[app.id] } : {}),
                        })
                      }
                    >
                      <Check className="h-3.5 w-3.5" />
                      Approve Exact Action
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={decideMutation.isPending}
                      onClick={() =>
                        decideMutation.mutate({
                          id: app.id,
                          decision: "reject",
                          ...(reasons[app.id] ? { reason: reasons[app.id] } : {}),
                        })
                      }
                    >
                      <X className="h-3.5 w-3.5" />
                      Reject
                    </Button>
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
