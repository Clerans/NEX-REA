import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Copy, History, Plus, Power, Shield } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { AgentProfileItem } from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";

export function AgentProfilesPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("RESEARCH");
  const [systemInstruction, setSystemInstruction] = useState("");
  const [riskCeiling, setRiskCeiling] = useState<"LOW" | "MEDIUM" | "HIGH">("MEDIUM");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const profilesQuery = useQuery({
    queryKey: ["agent-profiles", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ profiles: AgentProfileItem[] }>(
        `/api/v1/agent-profiles?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const detailQuery = useQuery({
    queryKey: ["agent-profile-detail", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => apiFetch<{ profile: AgentProfileItem }>(`/api/v1/agent-profiles/${selectedId}`),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/agent-profiles", {
        method: "POST",
        body: {
          workspaceId: activeWorkspaceId,
          name,
          slug: slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          description,
          category,
          systemInstruction,
          riskCeiling,
          allowedTools: ["builtin.knowledge.search_documents", "builtin.knowledge.search_memory"],
        },
      }),
    onSuccess: () => {
      setName("");
      setSlug("");
      setDescription("");
      setSystemInstruction("");
      qc.invalidateQueries({ queryKey: ["agent-profiles", activeWorkspaceId] });
      toast({ title: "Specialist profile created.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const cloneMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/agent-profiles/${id}/clone`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["agent-profiles", activeWorkspaceId] });
      toast({ title: "Profile cloned.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      apiFetch(`/api/v1/agent-profiles/${id}`, {
        method: "PATCH",
        body: { enabled },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["agent-profiles", activeWorkspaceId] });
      toast({ title: "Profile status updated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const restoreMutation = useMutation({
    mutationFn: ({ id, version }: { id: string; version: number }) =>
      apiFetch(`/api/v1/agent-profiles/${id}`, {
        method: "PATCH",
        body: { restoreVersion: version },
      }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["agent-profiles", activeWorkspaceId] });
      qc.invalidateQueries({ queryKey: ["agent-profile-detail", vars.id] });
      toast({ title: `Restored version ${vars.version}.`, variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const profiles = profilesQuery.data?.profiles ?? [];
  const selectedProfile = detailQuery.data?.profile;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="border-b border-border pb-4">
        <h1 className="font-serif text-2xl font-semibold text-foreground">
          Specialist Agent Profiles
        </h1>
        <p className="text-sm text-muted">
          Configure role instructions, tool allowlists, risk ceilings, and versioned budgets.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="space-y-3 rounded-xl border border-border bg-surface p-4 lg:col-span-4">
          <h2 className="text-sm font-semibold text-foreground">New Specialist Profile</h2>
          <Input
            placeholder="Profile Name (e.g., Security Reviewer)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            placeholder="Slug (e.g., security-reviewer)"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
          >
            <option value="RESEARCH">RESEARCH</option>
            <option value="SOFTWARE_ENGINEERING">SOFTWARE_ENGINEERING</option>
            <option value="DATA_ANALYSIS">DATA_ANALYSIS</option>
            <option value="DOCUMENTATION">DOCUMENTATION</option>
            <option value="BUSINESS_ANALYSIS">BUSINESS_ANALYSIS</option>
            <option value="WORKFLOW">WORKFLOW</option>
          </select>
          <select
            value={riskCeiling}
            onChange={(e) => setRiskCeiling(e.target.value as "LOW" | "MEDIUM" | "HIGH")}
            className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
          >
            <option value="LOW">Risk Ceiling: LOW</option>
            <option value="MEDIUM">Risk Ceiling: MEDIUM</option>
            <option value="HIGH">Risk Ceiling: HIGH</option>
          </select>
          <Input
            placeholder="Short description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <Textarea
            rows={4}
            placeholder="System instruction for this specialist..."
            value={systemInstruction}
            onChange={(e) => setSystemInstruction(e.target.value)}
          />
          <Button
            className="w-full"
            disabled={!name.trim() || !systemInstruction.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            <Plus className="h-4 w-4" />
            Create Profile
          </Button>
        </section>

        <section className="space-y-4 lg:col-span-8">
          <div className="grid gap-3 sm:grid-cols-2">
            {profiles.map((p) => (
              <div
                key={p.id}
                className={`rounded-xl border p-4 transition-colors ${
                  selectedId === p.id ? "border-accent bg-accent/5" : "border-border bg-surface"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedId(p.id)}
                    className="text-left"
                  >
                    <div className="flex items-center gap-2">
                      <Bot className="h-4 w-4 text-accent" />
                      <span className="text-sm font-semibold text-foreground">{p.name}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted">{p.description}</p>
                  </button>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      p.enabled ? "bg-emerald-500/15 text-emerald-600" : "bg-surface-muted text-muted"
                    }`}
                  >
                    v{p.currentVersion}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="rounded bg-surface-muted px-2 py-0.5 text-[10px] font-medium text-muted">
                    {p.category}
                  </span>
                  {p.isBuiltin && (
                    <span className="inline-flex items-center gap-1 rounded bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
                      <Shield className="h-3 w-3" />
                      Built-in
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => cloneMutation.mutate(p.id)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Clone
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => toggleMutation.mutate({ id: p.id, enabled: !p.enabled })}
                  >
                    <Power className="h-3.5 w-3.5" />
                    {p.enabled ? "Disable" : "Enable"}
                  </Button>
                </div>
              </div>
            ))}
          </div>

          {selectedProfile && selectedProfile.versions && (
            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="mb-3 flex items-center gap-2">
                <History className="h-4 w-4 text-accent" />
                <h3 className="text-sm font-semibold text-foreground">
                  Version History — {selectedProfile.name}
                </h3>
              </div>
              <ul className="space-y-2">
                {selectedProfile.versions.map((v) => (
                  <li
                    key={v.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-foreground">
                        Version {v.version} · Risk Ceiling: {v.riskCeiling}
                      </p>
                      <p className="mt-1 line-clamp-2 text-muted">{v.systemInstruction}</p>
                    </div>
                    {v.version !== selectedProfile.currentVersion && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          restoreMutation.mutate({ id: selectedProfile.id, version: v.version })
                        }
                      >
                        Restore
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
