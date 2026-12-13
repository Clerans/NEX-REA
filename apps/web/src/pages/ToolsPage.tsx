import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, Wrench } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { WorkspaceToolItem } from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

export function ToolsPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const toolsQuery = useQuery({
    queryKey: ["workspace-tools", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ tools: WorkspaceToolItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/tools`),
  });

  const policyMutation = useMutation({
    mutationFn: (input: {
      toolKey: string;
      enabled: boolean;
      policyOverride: "AUTO" | "ASK" | "DENY";
    }) =>
      apiFetch(`/api/v1/workspaces/${activeWorkspaceId}/tool-policies`, {
        method: "PUT",
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["workspace-tools", activeWorkspaceId] });
      toast({ title: "Tool permission policy updated", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Failed to update policy",
        description: err instanceof ApiError ? err.message : "Permission denied or validation error",
        variant: "error",
      });
    },
  });

  const tools = toolsQuery.data?.tools ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="font-serif text-xl font-semibold text-foreground">Tool Registry &amp; Permissions</h1>
          <p className="text-xs text-muted">
            Authorize built-in workspace capabilities and discovered MCP tools. High and critical tools always
            require explicit human approval.
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-border bg-surface-muted/40 p-3 text-xs text-muted">
          <ShieldAlert className="h-4 w-4 shrink-0 text-accent" />
          <span>
            Models only see tools authorized (<strong className="text-foreground">AUTO</strong> or{" "}
            <strong className="text-foreground">ASK</strong>) for the current workspace. Platform and
            organization denylists strictly override workspace rules.
          </span>
        </div>

        {toolsQuery.isLoading ? (
          <p className="text-xs text-muted">Loading tool catalog...</p>
        ) : (
          <div className="space-y-3">
            {tools.map((tool) => (
              <Card key={tool.id} className="space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Wrench className="h-3.5 w-3.5 text-accent" />
                      <span className="font-mono text-xs font-semibold text-foreground">{tool.name}</span>
                      <Badge variant="accent">{tool.source}</Badge>
                      <Badge
                        variant={
                          tool.effectiveRiskLevel === "CRITICAL" || tool.effectiveRiskLevel === "HIGH"
                            ? "destructive"
                            : tool.effectiveRiskLevel === "MEDIUM"
                              ? "warning"
                              : "success"
                        }
                      >
                        {tool.effectiveRiskLevel}
                      </Badge>
                      <Badge
                        variant={
                          tool.effectiveDecision === "AUTO"
                            ? "success"
                            : tool.effectiveDecision === "ASK"
                              ? "warning"
                              : "destructive"
                        }
                      >
                        {tool.effectiveDecision}
                      </Badge>
                    </div>
                    <p className="text-xs text-foreground">{tool.description}</p>
                    <p className="text-[11px] text-muted">
                      Policy v{tool.policyVersion}: {tool.decisionReason}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {(["AUTO", "ASK", "DENY"] as const).map((mode) => (
                      <Button
                        key={mode}
                        size="sm"
                        aria-label={`Set policy ${mode} for ${tool.name}`}
                        variant={tool.effectiveDecision === mode ? "default" : "outline"}
                        disabled={policyMutation.isPending}
                        onClick={() =>
                          policyMutation.mutate({
                            toolKey: tool.id,
                            enabled: mode !== "DENY",
                            policyOverride: mode,
                          })
                        }
                      >
                        {mode}
                      </Button>
                    ))}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
