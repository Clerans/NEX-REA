import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Plug, Power, PowerOff, RefreshCw, Shield, Trash2, Wrench } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { McpDiscoveredToolItem, McpServerItem } from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";

export function McpServersPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [transportType, setTransportType] = useState<"STREAMABLE_HTTP" | "STDIO">("STREAMABLE_HTTP");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [allowLocalhost, setAllowLocalhost] = useState(false);
  const [authToken, setAuthToken] = useState("");
  const [inspectServerId, setInspectServerId] = useState<string | null>(null);

  const serversQuery = useQuery({
    queryKey: ["mcp-servers", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ servers: McpServerItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/mcp/servers`),
  });

  const toolsQuery = useQuery({
    queryKey: ["mcp-server-tools", inspectServerId],
    enabled: Boolean(inspectServerId),
    queryFn: () =>
      apiFetch<{ tools: McpDiscoveredToolItem[] }>(`/api/v1/mcp/servers/${inspectServerId}/tools`),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ server: McpServerItem }>(`/api/v1/workspaces/${activeWorkspaceId}/mcp/servers`, {
        method: "POST",
        body: {
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          transportType,
          ...(transportType === "STREAMABLE_HTTP"
            ? { endpointUrl: endpointUrl.trim(), allowLocalhost }
            : {
                command: command.trim(),
                args: argsText
                  .split(/\s+/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              }),
          ...(authToken.trim() ? { authToken: authToken.trim() } : {}),
        },
      }),
    onSuccess: () => {
      setName("");
      setDescription("");
      setEndpointUrl("");
      setCommand("");
      setArgsText("");
      setAuthToken("");
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers", activeWorkspaceId] });
      toast({ title: "MCP server registered", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "MCP server rejected",
        description: err instanceof ApiError ? err.message : "Validation or SSRF security policy violation",
        variant: "error",
      });
    },
  });

  const connectMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/mcp/servers/${id}/connect`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers", activeWorkspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["workspace-tools", activeWorkspaceId] });
      toast({ title: "MCP server connected & tools discovered (default-deny)", variant: "success" });
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers", activeWorkspaceId] });
      toast({
        title: "MCP connection failed",
        description: err instanceof ApiError ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/mcp/servers/${id}/disconnect`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers", activeWorkspaceId] });
      toast({ title: "MCP server disconnected", variant: "info" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/mcp/servers/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers", activeWorkspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["workspace-tools", activeWorkspaceId] });
      toast({ title: "MCP server deleted", variant: "info" });
    },
  });

  const servers = serversQuery.data?.servers ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="font-serif text-xl font-semibold text-foreground">MCP Servers</h1>
          <p className="text-xs text-muted">
            Connect external Model Context Protocol servers safely. Newly discovered tools are placed in{" "}
            <strong className="text-foreground">DENY</strong> state until explicitly authorized.
          </p>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div>
            <strong>Security Boundary:</strong> All HTTP MCP endpoints undergo SSRF DNS and IP validation. Bearer
            tokens are encrypted via AES-256-GCM envelope encryption and are never exposed after saving.
          </div>
        </div>

        {/* Register Server Form */}
        <Card className="space-y-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Plug className="h-4 w-4 text-accent" />
            Register External MCP Server
          </h2>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              createMutation.mutate();
            }}
            className="space-y-3"
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="mcp-name" className="text-xs font-medium">
                  Server Name
                </label>
                <Input
                  id="mcp-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Docs Knowledge MCP"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="mcp-transport" className="text-xs font-medium">
                  Transport Type
                </label>
                <select
                  id="mcp-transport"
                  value={transportType}
                  onChange={(e) => setTransportType(e.target.value as "STREAMABLE_HTTP" | "STDIO")}
                  className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
                >
                  <option value="STREAMABLE_HTTP">Streamable HTTP (HTTPS / SSRF-Guarded)</option>
                  <option value="STDIO">Stdio Subprocess (Admin Allowlist Only)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="mcp-token" className="text-xs font-medium">
                  Bearer Auth Token (Optional, Vaulted)
                </label>
                <Input
                  id="mcp-token"
                  type="password"
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                  placeholder="Encrypted in vault..."
                />
              </div>
            </div>

            {transportType === "STREAMABLE_HTTP" ? (
              <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="mcp-endpoint" className="text-xs font-medium">
                    MCP Endpoint URL
                  </label>
                  <Input
                    id="mcp-endpoint"
                    required
                    value={endpointUrl}
                    onChange={(e) => setEndpointUrl(e.target.value)}
                    placeholder="https://mcp.example.com/mcp"
                  />
                </div>
                <label className="flex h-9 items-center gap-2 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowLocalhost}
                    onChange={(e) => setAllowLocalhost(e.target.checked)}
                    className="rounded border-border"
                  />
                  Allow loopback HTTP (dev/test only)
                </label>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="mcp-command" className="text-xs font-medium">
                    Allowlisted Executable
                  </label>
                  <Input
                    id="mcp-command"
                    required
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="node"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="mcp-args" className="text-xs font-medium">
                    Arguments (Space-Separated)
                  </label>
                  <Input
                    id="mcp-args"
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="server.js --read-only"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional description of capabilities & purpose"
                className="max-w-md text-xs"
              />
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Validating..." : "Save MCP Server"}
              </Button>
            </div>
          </form>
        </Card>

        {/* Server Inventory */}
        {serversQuery.isLoading ? (
          <p className="text-xs text-muted">Loading workspace MCP servers...</p>
        ) : servers.length === 0 ? (
          <Card>
            <p className="text-xs text-muted">No MCP servers configured in this workspace yet.</p>
          </Card>
        ) : (
          <div className="space-y-3">
            {servers.map((srv) => (
              <Card key={srv.id} className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-serif text-sm font-semibold text-foreground">{srv.name}</span>
                      <Badge variant={srv.status === "CONNECTED" ? "success" : srv.status === "ERROR" ? "destructive" : "default"}>
                        {srv.status}
                      </Badge>
                      <Badge variant="accent">{srv.transportType}</Badge>
                      <Badge>{srv.toolCount} discovered tools</Badge>
                    </div>
                    <p className="font-mono text-[11px] text-muted">
                      {srv.transportType === "STREAMABLE_HTTP"
                        ? srv.endpointUrl
                        : `${srv.command} ${srv.args.join(" ")}`}
                    </p>
                    {srv.credentials.length > 0 && (
                      <p className="flex items-center gap-1 text-[11px] text-muted">
                        <Shield className="h-3 w-3 text-accent" />
                        Vaulted credential: {srv.credentials[0]?.keyMask}
                      </p>
                    )}
                    {srv.lastError && (
                      <p className="rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                        {srv.lastError}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {srv.status === "CONNECTED" ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => connectMutation.mutate(srv.id)}
                          disabled={connectMutation.isPending}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Refresh Tools
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => disconnectMutation.mutate(srv.id)}
                          disabled={disconnectMutation.isPending}
                        >
                          <PowerOff className="h-3.5 w-3.5" />
                          Disconnect
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => connectMutation.mutate(srv.id)}
                        disabled={connectMutation.isPending}
                      >
                        <Power className="h-3.5 w-3.5" />
                        Connect &amp; Discover
                      </Button>
                    )}

                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setInspectServerId(srv.id)}
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      Tools
                    </Button>

                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete MCP server ${srv.name}`}
                      onClick={() => deleteMutation.mutate(srv.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted hover:text-destructive" />
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}

        <Dialog open={Boolean(inspectServerId)} onOpenChange={(o) => !o && setInspectServerId(null)}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Discovered MCP Tools</DialogTitle>
              <DialogDescription>
                All newly discovered tools default to DENY until configured in Tools policy.
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-[420px] space-y-2 overflow-y-auto text-xs">
              {(toolsQuery.data?.tools ?? []).length === 0 ? (
                <p className="text-muted">No discovered tools cached for this server. Click Connect &amp; Discover.</p>
              ) : (
                (toolsQuery.data?.tools ?? []).map((t) => (
                  <div key={t.id} className="rounded-xl border border-border bg-surface-muted/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">{t.externalName}</span>
                      <Badge variant={t.assignedRiskLevel === "CRITICAL" ? "destructive" : "warning"}>
                        {t.assignedRiskLevel}
                      </Badge>
                    </div>
                    <p className="mt-1 text-muted">{t.description}</p>
                    <pre className="mt-2 overflow-x-auto rounded bg-surface p-2 font-mono text-[10px] text-muted">
                      {JSON.stringify(t.inputSchemaJson, null, 2)}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
