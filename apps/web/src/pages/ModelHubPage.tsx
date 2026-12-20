import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Cpu, KeyRound, Plus, ShieldAlert, Trash2, BarChart3 } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type {
  ModelCatalogItem,
  ModelPreferenceItem,
  ProviderCredentialItem,
  ProviderRegistryItem,
  ProviderSlug,
} from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function ModelHubPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Add credential form
  const [providerSlug, setProviderSlug] = useState<ProviderSlug>("openai");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");

  // Routing preference state
  const [mode, setMode] = useState<"MANUAL" | "AUTO">("AUTO");
  const [strategy, setStrategy] = useState<"balanced" | "cost" | "latency">("balanced");
  const [preferredPair, setPreferredPair] = useState("");
  const [requireSamePrivacyClass, setRequireSamePrivacyClass] = useState(false);

  const registryQuery = useQuery({
    queryKey: ["provider-registry"],
    queryFn: () => apiFetch<{ providers: ProviderRegistryItem[] }>("/api/v1/providers/registry"),
  });

  const credentialsQuery = useQuery({
    queryKey: ["provider-credentials", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ credentials: ProviderCredentialItem[] }>(
        `/api/v1/workspaces/${activeWorkspaceId}/providers`,
      ),
  });

  const modelsQuery = useQuery({
    queryKey: ["models", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ models: ModelCatalogItem[]; preference: ModelPreferenceItem | null }>(
        `/api/v1/workspaces/${activeWorkspaceId}/models`,
      ),
  });

  const healthQuery = useQuery({
    queryKey: ["providers-health"],
    queryFn: () =>
      apiFetch<{
        providers: Array<{
          provider: string;
          circuitState: string;
          recentFailures: number;
          healthState: string;
        }>;
      }>("/api/v1/providers/health"),
  });

  const userRoutingPrefQuery = useQuery({
    queryKey: ["user-routing-preferences"],
    queryFn: () =>
      apiFetch<{
        preference: {
          defaultMode: "COST_OPTIMIZED" | "BALANCED" | "QUALITY_FIRST" | "LOW_LATENCY" | "USER_SELECTED";
          pinModel: boolean;
        } | null;
      }>("/api/v1/users/me/routing/preferences"),
  });

  const updateUserRoutingMode = useMutation({
    mutationFn: (defaultMode: "COST_OPTIMIZED" | "BALANCED" | "QUALITY_FIRST" | "LOW_LATENCY" | "USER_SELECTED") =>
      apiFetch("/api/v1/users/me/routing/preferences", {
        method: "PATCH",
        body: JSON.stringify({ defaultMode }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["user-routing-preferences"] });
      toast({ title: "Routing intelligence mode updated", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Failed to update routing mode",
        variant: "error",
      });
    },
  });

  useEffect(() => {
    const pref = modelsQuery.data?.preference;
    if (!pref) return;
    setMode(pref.mode);
    setStrategy(pref.strategy);
    setPreferredPair(
      pref.preferredProvider && pref.preferredModel
        ? `${pref.preferredProvider}:${pref.preferredModel}`
        : "",
    );
    setRequireSamePrivacyClass(Boolean(pref.orgPolicyJson?.requireSamePrivacyClass));
  }, [modelsQuery.data?.preference]);

  const addCredentialMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/workspaces/${activeWorkspaceId}/providers`, {
        method: "POST",
        body: {
          providerSlug,
          label: label.trim() || `${providerSlug}-key`,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        },
      }),
    onSuccess: () => {
      setLabel("");
      setApiKey("");
      setBaseUrl("");
      void queryClient.invalidateQueries({ queryKey: ["provider-credentials", activeWorkspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["models", activeWorkspaceId] });
      toast({ title: "Encrypted provider credential stored", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Failed to store credential",
        description: err instanceof ApiError ? err.message : "Validation error",
        variant: "error",
      });
    },
  });

  const deleteCredentialMutation = useMutation({
    mutationFn: (credentialId: string) =>
      apiFetch(`/api/v1/workspaces/${activeWorkspaceId}/providers/${credentialId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["provider-credentials", activeWorkspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["models", activeWorkspaceId] });
      toast({ title: "Provider credential deleted", variant: "info" });
    },
  });

  const savePreferenceMutation = useMutation({
    mutationFn: () => {
      const [prov, ...rest] = preferredPair.split(":");
      const mod = rest.join(":");
      return apiFetch(`/api/v1/workspaces/${activeWorkspaceId}/model-preferences`, {
        method: "PUT",
        body: {
          mode,
          strategy,
          ...(prov ? { preferredProvider: prov } : {}),
          ...(mod ? { preferredModel: mod } : {}),
          orgPolicy: { requireSamePrivacyClass },
        },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["models", activeWorkspaceId] });
      toast({ title: "Workspace routing preferences saved", variant: "success" });
    },
  });

  const registry = registryQuery.data?.providers ?? [];
  const selectedProviderMeta = registry.find((p) => p.slug === providerSlug);
  const credentials = credentialsQuery.data?.credentials ?? [];
  const models = modelsQuery.data?.models ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
              Model Hub &amp; Encrypted Provider Vault
            </h1>
            <p className="mt-1 text-sm text-muted">
              Credentials are envelope-encrypted with AES-256-GCM; plaintext keys are never returned to the browser.
            </p>
          </div>
          <Link to="/usage">
            <Button variant="outline" size="sm">
              <BarChart3 className="h-4 w-4" />
              View Usage &amp; Costs
            </Button>
          </Link>
        </div>

        {/* Provider Vault Credentials */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card className="space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold text-foreground">Connect AI Provider</h2>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                addCredentialMutation.mutate();
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Provider</label>
                  <select
                    value={providerSlug}
                    onChange={(e) => setProviderSlug(e.target.value as ProviderSlug)}
                    className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
                  >
                    {registry.map((p) => (
                      <option key={p.slug} value={p.slug}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Label</label>
                  <Input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Production Key"
                  />
                </div>
              </div>

              {selectedProviderMeta?.requiresApiKey !== false && (
                <div className="space-y-1">
                  <label className="text-xs font-medium">API Key (Encrypted at Rest)</label>
                  <Input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-..."
                  />
                </div>
              )}

              {selectedProviderMeta?.supportsCustomBaseUrl && (
                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Endpoint URL (SSRF-Validated {selectedProviderMeta.defaultBaseUrl})
                  </label>
                  <Input
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={selectedProviderMeta.defaultBaseUrl ?? "https://..."}
                  />
                </div>
              )}

              <Button type="submit" size="sm" disabled={addCredentialMutation.isPending}>
                <Plus className="h-3.5 w-3.5" />
                {addCredentialMutation.isPending ? "Encrypting..." : "Save Provider Credential"}
              </Button>
            </form>
          </Card>

          <Card className="space-y-4">
            <h2 className="text-sm font-semibold text-foreground">Configured Provider Connections</h2>
            {credentials.length === 0 ? (
              <p className="text-xs text-muted">
                No credentials stored in this workspace yet. Add OpenAI, Anthropic, Gemini, OpenRouter, or Ollama.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {credentials.map((cred) => (
                  <li key={cred.id} className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-foreground">{cred.label}</span>
                        <Badge variant="accent">{cred.providerSlug}</Badge>
                        <Badge variant="success">v{cred.keyVersion}</Badge>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-muted">
                        Mask: {cred.keyMask} {cred.baseUrl ? `· ${cred.baseUrl}` : ""}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete credential ${cred.label}`}
                      onClick={() => deleteCredentialMutation.mutate(cred.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted hover:text-destructive" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {/* Workspace Default Routing Preferences */}
        <Card className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">Workspace Routing Preferences</h2>
            <Button
              size="sm"
              onClick={() => savePreferenceMutation.mutate()}
              disabled={savePreferenceMutation.isPending}
            >
              {savePreferenceMutation.isPending ? "Saving..." : "Save Preference"}
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="text-xs font-medium">Default Routing Mode</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as "MANUAL" | "AUTO")}
                className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
              >
                <option value="AUTO">Automatic Capability Routing</option>
                <option value="MANUAL">Manual Default Model</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Auto Strategy</label>
              <select
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as "balanced" | "cost" | "latency")}
                className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
              >
                <option value="balanced">Balanced</option>
                <option value="cost">Lowest Cost</option>
                <option value="latency">Lowest Latency</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Preferred Model</label>
              <select
                value={preferredPair}
                onChange={(e) => setPreferredPair(e.target.value)}
                className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs"
              >
                <option value="">None (First Healthy)</option>
                {models.map((m) => (
                  <option key={`${m.provider}:${m.modelId}`} value={`${m.provider}:${m.modelId}`}>
                    {m.provider} · {m.displayName}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={requireSamePrivacyClass}
              onChange={(e) => setRequireSamePrivacyClass(e.target.checked)}
            />
            Enforce strict privacy-class isolation on fallback policies
          </label>
        </Card>

        {/* Live Backend Model Catalog */}
        <Card className="space-y-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-foreground">
              Backend Model Registry ({models.length} models)
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-left text-muted">
                  <th className="py-2 pr-3 font-medium">Provider / Model</th>
                  <th className="py-2 pr-3 font-medium">Context</th>
                  <th className="py-2 pr-3 font-medium">Capabilities</th>
                  <th className="py-2 pr-3 font-medium">Rate (per 1M)</th>
                  <th className="py-2 font-medium">Availability</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {models.map((m) => (
                  <tr key={`${m.provider}:${m.modelId}`}>
                    <td className="py-2.5 pr-3">
                      <p className="font-semibold text-foreground">{m.displayName}</p>
                      <p className="font-mono text-[11px] text-muted">
                        {m.provider}:{m.modelId}
                      </p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px]">
                      {m.capabilities.maxContextTokens
                        ? `${Math.round(m.capabilities.maxContextTokens / 1000)}k`
                        : "—"}
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="flex flex-wrap gap-1">
                        {m.capabilities.tools && <Badge>Tools</Badge>}
                        {m.capabilities.vision && <Badge>Vision</Badge>}
                        {m.capabilities.reasoning && <Badge>Reasoning</Badge>}
                        {m.capabilities.jsonMode && <Badge>JSON</Badge>}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-muted">
                      {m.pricingMicros
                        ? `In: $${(m.pricingMicros.inputPer1MTokensMicros / 1_000_000).toFixed(2)} / Out: $${(m.pricingMicros.outputPer1MTokensMicros / 1_000_000).toFixed(2)}`
                        : "Free / Local"}
                    </td>
                    <td className="py-2.5">
                      {m.blockedByOrg ? (
                        <Badge variant="destructive">Blocked by Org</Badge>
                      ) : !m.configuredInWorkspace ? (
                        <Badge variant="warning">Unconfigured</Badge>
                      ) : m.providerHealthy && m.modelHealthy ? (
                        <Badge variant="success">
                          <CheckCircle2 className="h-3 w-3" /> Available
                        </Badge>
                      ) : (
                        <Badge variant="destructive">
                          <ShieldAlert className="h-3 w-3" /> Circuit Open
                        </Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Provider Health &amp; Intelligence Mode
              </h2>
              <p className="text-xs text-muted">
                Evidence-based provider circuit state and personal routing optimization mode.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(["COST_OPTIMIZED", "BALANCED", "QUALITY_FIRST", "LOW_LATENCY"] as const).map((m) => {
                const active = (userRoutingPrefQuery.data?.preference?.defaultMode ?? "BALANCED") === m;
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={updateUserRoutingMode.isPending}
                    onClick={() => updateUserRoutingMode.mutate(m)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                      active
                        ? "border-accent bg-accent/15 text-foreground"
                        : "border-border bg-background text-muted hover:text-foreground"
                    }`}
                  >
                    {m.replace("_", " ")}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {(healthQuery.data?.providers ?? []).map((p) => (
              <div
                key={p.provider}
                className="rounded-lg border border-border/70 bg-background/60 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-mono font-semibold uppercase">{p.provider}</span>
                  <Badge
                    variant={
                      p.healthState === "UNAVAILABLE"
                        ? "destructive"
                        : p.healthState === "DEGRADED"
                          ? "warning"
                          : "default"
                    }
                  >
                    {p.healthState}
                  </Badge>
                </div>
                <p className="mt-1.5 text-[11px] text-muted">
                  Circuit: {p.circuitState} · Failures: {p.recentFailures}
                </p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
