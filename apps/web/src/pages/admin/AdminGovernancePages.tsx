import { useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, ApiError } from "@/lib/api";
import { useToast } from "@/lib/toast";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function AdminOrganizationsPage() {
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["admin-orgs", search],
    queryFn: () =>
      apiFetch<{
        organizations: Array<{
          id: string;
          name: string;
          slug: string;
          status: string;
          _count: { memberships: number; workspaces: number };
        }>;
        total: number;
      }>(`/api/v1/admin/organizations?limit=25&search=${encodeURIComponent(search)}`),
  });

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif text-xl font-semibold">Organizations ({query.data?.total ?? 0})</h1>
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name or slug..."
          className="max-w-xs"
        />
      </div>
      <Card>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted">
              <th className="py-2">Organization</th>
              <th className="py-2">Status</th>
              <th className="py-2">Members / Workspaces</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {(query.data?.organizations ?? []).map((o) => (
              <tr key={o.id} className="border-b border-border/50">
                <td className="py-2 font-medium">
                  {o.name} <span className="font-mono text-muted">({o.slug})</span>
                </td>
                <td className="py-2">
                  <Badge variant={o.status === "ACTIVE" ? "success" : "destructive"}>{o.status}</Badge>
                </td>
                <td className="py-2">
                  {o._count.memberships} / {o._count.workspaces}
                </td>
                <td className="py-2 text-right">
                  <Link to={`/admin/organizations/${o.id}`} className="text-accent hover:underline">
                    Inspect
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

export function AdminOrganizationDetailPage() {
  const { orgId } = useParams();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const query = useQuery({
    queryKey: ["admin-org-detail", orgId],
    enabled: Boolean(orgId),
    queryFn: () =>
      apiFetch<{
        organization: { id: string; name: string; slug: string; status: string };
      }>(`/api/v1/admin/organizations/${orgId}`),
  });

  const actionMutation = useMutation({
    mutationFn: (action: "suspend" | "reactivate") =>
      apiFetch(`/api/v1/admin/organizations/${orgId}/${action}`, {
        method: "POST",
        body: { reason: reason.trim() },
      }),
    onSuccess: () => {
      setReason("");
      void qc.invalidateQueries({ queryKey: ["admin-org-detail", orgId] });
      toast({ title: "Organization status updated", variant: "success" });
    },
    onError: (e) => toast({ title: e instanceof ApiError ? e.message : "Action failed", variant: "error" }),
  });

  const org = query.data?.organization;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Organization: {org?.name ?? orgId}</h1>
      {org && (
        <Card className="space-y-3 text-xs">
          <p>
            Slug: <span className="font-mono">{org.slug}</span> · Status: <Badge>{org.status}</Badge>
          </p>
          <div className="flex flex-wrap gap-2">
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Audit reason (required)..."
              className="max-w-sm"
            />
            {org.status === "ACTIVE" ? (
              <Button
                size="sm"
                variant="destructive"
                disabled={reason.trim().length < 3 || actionMutation.isPending}
                onClick={() => actionMutation.mutate("suspend")}
              >
                Suspend Organization
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={reason.trim().length < 3 || actionMutation.isPending}
                onClick={() => actionMutation.mutate("reactivate")}
              >
                Reactivate Organization
              </Button>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}

export function AdminUsersPage() {
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["admin-users", search],
    queryFn: () =>
      apiFetch<{
        users: Array<{
          id: string;
          email: string;
          displayName: string;
          isActive: boolean;
          emailVerifiedAt: string | null;
          mfaConfiguration: { status: string } | null;
        }>;
        total: number;
      }>(`/api/v1/admin/users?limit=25&search=${encodeURIComponent(search)}`),
  });

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif text-xl font-semibold">Users ({query.data?.total ?? 0})</h1>
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search email or name..."
          className="max-w-xs"
        />
      </div>
      <Card>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted">
              <th className="py-2">User</th>
              <th className="py-2">Status</th>
              <th className="py-2">Email Verified</th>
              <th className="py-2">MFA</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {(query.data?.users ?? []).map((u) => (
              <tr key={u.id} className="border-b border-border/50">
                <td className="py-2">
                  {u.displayName} <span className="font-mono text-muted">({u.email})</span>
                </td>
                <td className="py-2">
                  <Badge variant={u.isActive ? "success" : "destructive"}>
                    {u.isActive ? "Active" : "Suspended"}
                  </Badge>
                </td>
                <td className="py-2">{u.emailVerifiedAt ? "Verified" : "Unverified"}</td>
                <td className="py-2">{u.mfaConfiguration?.status ?? "DISABLED"}</td>
                <td className="py-2 text-right">
                  <Link to={`/admin/users/${u.id}`} className="text-accent hover:underline">
                    Inspect
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

export function AdminUserDetailPage() {
  const { userId } = useParams();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const query = useQuery({
    queryKey: ["admin-user-detail", userId],
    enabled: Boolean(userId),
    queryFn: () =>
      apiFetch<{
        user: { id: string; email: string; displayName: string; isActive: boolean };
        sessions: Array<{ id: string; assuranceLevel: string; deviceBrowser: string }>;
      }>(`/api/v1/admin/users/${userId}`),
  });

  const actionMutation = useMutation({
    mutationFn: (action: "suspend" | "reactivate" | "revoke-sessions") =>
      apiFetch(`/api/v1/admin/users/${userId}/${action}`, {
        method: "POST",
        body: { reason: reason.trim() },
      }),
    onSuccess: () => {
      setReason("");
      void qc.invalidateQueries({ queryKey: ["admin-user-detail", userId] });
      toast({ title: "User governance action completed", variant: "success" });
    },
    onError: (e) => toast({ title: e instanceof ApiError ? e.message : "Failed", variant: "error" }),
  });

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">
        User: {query.data?.user.email ?? userId}
      </h1>
      <Card className="space-y-3 text-xs">
        <p>Active sessions: {query.data?.sessions.length ?? 0}</p>
        <div className="flex flex-wrap gap-2">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Audit reason..."
            className="max-w-sm"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={reason.trim().length < 3 || actionMutation.isPending}
            onClick={() => actionMutation.mutate("revoke-sessions")}
          >
            Revoke Sessions
          </Button>
          {query.data?.user.isActive ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={reason.trim().length < 3 || actionMutation.isPending}
              onClick={() => actionMutation.mutate("suspend")}
            >
              Suspend Account
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={reason.trim().length < 3 || actionMutation.isPending}
              onClick={() => actionMutation.mutate("reactivate")}
            >
              Reactivate Account
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}

export function AdminBillingPage() {
  const query = useQuery({
    queryKey: ["admin-billing"],
    queryFn: () =>
      apiFetch<{
        plans: Array<{ id: string; tier: string; name: string }>;
        subscriptions: Array<{ id: string; status: string; organization: { name: string }; plan: { tier: string } }>;
      }>("/api/v1/admin/billing"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Platform Billing &amp; Subscriptions</h1>
      <Card className="text-xs">
        <p className="mb-2 font-semibold">Plans ({query.data?.plans.length ?? 0})</p>
        <div className="flex flex-wrap gap-2">
          {(query.data?.plans ?? []).map((p) => (
            <Badge key={p.id}>{p.tier}: {p.name}</Badge>
          ))}
        </div>
      </Card>
      <Card className="text-xs">
        <p className="mb-2 font-semibold">Recent Subscriptions ({query.data?.subscriptions.length ?? 0})</p>
        {(query.data?.subscriptions ?? []).map((s) => (
          <div key={s.id} className="flex justify-between border-b border-border/50 py-1.5">
            <span>{s.organization.name} ({s.plan.tier})</span>
            <Badge>{s.status}</Badge>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminUsagePage() {
  const query = useQuery({
    queryKey: ["admin-usage"],
    queryFn: () =>
      apiFetch<{
        byResourceType: Array<{ resourceType: string; _count: { id: number }; _sum: { quantity: string } }>;
      }>("/api/v1/admin/usage"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Platform Usage &amp; Quotas</h1>
      <Card className="text-xs">
        {(query.data?.byResourceType ?? []).map((r) => (
          <div key={r.resourceType} className="flex justify-between border-b border-border/50 py-2 font-mono">
            <span>{r.resourceType}</span>
            <span>{r._count.id} events · qty {r._sum.quantity}</span>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminProvidersPage() {
  const query = useQuery({
    queryKey: ["admin-providers"],
    queryFn: () =>
      apiFetch<{
        health: Array<{ provider: string; healthState: string; circuitState: string }>;
        capabilities: Array<{ provider: string; modelId: string; availabilityStatus: string }>;
      }>("/api/v1/admin/providers"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Providers &amp; Model Capabilities</h1>
      <Card className="text-xs">
        {(query.data?.capabilities ?? []).map((c) => (
          <div key={`${c.provider}:${c.modelId}`} className="flex justify-between border-b border-border/50 py-1.5 font-mono">
            <span>{c.provider}:{c.modelId}</span>
            <Badge>{c.availabilityStatus}</Badge>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminAgentsPage() {
  const query = useQuery({
    queryKey: ["admin-agents"],
    queryFn: () =>
      apiFetch<{
        agentRuns: Array<{ id: string; status: string; createdAt: string }>;
        workflowExecutions: Array<{ id: string; status: string; createdAt: string }>;
      }>("/api/v1/admin/agents"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Agent Runs &amp; Workflows</h1>
      <Card className="text-xs">
        <p className="mb-2 font-semibold">Recent Agent Runs ({query.data?.agentRuns.length ?? 0})</p>
        {(query.data?.agentRuns ?? []).map((r) => (
          <div key={r.id} className="flex justify-between border-b border-border/50 py-1.5 font-mono">
            <span>{r.id}</span>
            <Badge>{r.status}</Badge>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminJobsPage() {
  const query = useQuery({
    queryKey: ["admin-jobs"],
    queryFn: () =>
      apiFetch<{
        queueName: string;
        workerHeartbeat: string | null;
        counts: Record<string, number>;
      }>("/api/v1/admin/jobs"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Background Jobs (BullMQ)</h1>
      <Card className="space-y-2 text-xs">
        <p>Queue: <span className="font-mono">{query.data?.queueName}</span></p>
        <p>Worker Heartbeat: <span className="font-mono">{query.data?.workerHeartbeat ?? "Unavailable"}</span></p>
        <p className="font-mono">{JSON.stringify(query.data?.counts ?? {})}</p>
      </Card>
    </div>
  );
}

export function AdminSecurityPage() {
  const query = useQuery({
    queryKey: ["admin-security-events"],
    queryFn: () =>
      apiFetch<{
        events: Array<{ id: string; eventType: string; outcome: string; createdAt: string }>;
      }>("/api/v1/admin/security/events"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Platform Security Events</h1>
      <Card className="text-xs">
        {(query.data?.events ?? []).map((e) => (
          <div key={e.id} className="flex justify-between border-b border-border/50 py-1.5 font-mono">
            <span>{e.eventType} ({e.outcome})</span>
            <span className="text-muted">{new Date(e.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminAuditLogsPage() {
  const query = useQuery({
    queryKey: ["admin-audit-logs"],
    queryFn: () =>
      apiFetch<{
        auditLogs: Array<{ id: string; action: string; resourceType: string; createdAt: string }>;
      }>("/api/v1/admin/audit-logs"),
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Append-Only Audit Logs</h1>
      <Card className="text-xs">
        {(query.data?.auditLogs ?? []).map((a) => (
          <div key={a.id} className="flex justify-between border-b border-border/50 py-1.5 font-mono">
            <span>{a.action} · {a.resourceType}</span>
            <span className="text-muted">{new Date(a.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminConfigurationPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const query = useQuery({
    queryKey: ["admin-config"],
    queryFn: () =>
      apiFetch<{
        config: { platformName: string; supportEmail: string; registrationEnabled: boolean; maintenanceMode: boolean };
      }>("/api/v1/admin/config"),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/admin/config", {
        method: "PATCH",
        body: { maintenanceMode, reason: reason.trim() },
      }),
    onSuccess: () => {
      setReason("");
      void qc.invalidateQueries({ queryKey: ["admin-config"] });
      toast({ title: "Platform configuration updated", variant: "success" });
    },
  });

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Platform Configuration</h1>
      <Card className="space-y-3 text-xs">
        <p>Platform Name: <strong>{query.data?.config?.platformName}</strong></p>
        <p>Support Email: <span className="font-mono">{query.data?.config?.supportEmail}</span></p>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={maintenanceMode}
            onChange={(e) => setMaintenanceMode(e.target.checked)}
          />
          Maintenance Mode
        </label>
        <div className="flex gap-2">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Change reason..." />
          <Button size="sm" disabled={reason.trim().length < 3 || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            Save
          </Button>
        </div>
      </Card>
    </div>
  );
}

export function AdminPlatformRolesPage() {
  const query = useQuery({
    queryKey: ["admin-roles"],
    queryFn: () =>
      apiFetch<{
        memberships: Array<{ id: string; isActive: boolean; user: { email: string }; role: { key: string } }>;
      }>("/api/v1/admin/platform-roles"),
  });
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Platform Administrator Roles</h1>
      <Card className="text-xs">
        {(query.data?.memberships ?? []).map((m) => (
          <div key={m.id} className="flex justify-between border-b border-border/50 py-2">
            <span className="font-mono">{m.user.email}</span>
            <Badge variant={m.isActive ? "accent" : "destructive"}>{m.role.key}</Badge>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminSupportAccessPage() {
  const query = useQuery({
    queryKey: ["admin-support-access"],
    queryFn: () =>
      apiFetch<{
        requests: Array<{ id: string; status: string; reason: string; targetOrganization: { name: string } }>;
      }>("/api/v1/admin/support-access"),
  });
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="font-serif text-xl font-semibold">Support Access Governance</h1>
      <Card className="text-xs">
        {(query.data?.requests ?? []).map((r) => (
          <div key={r.id} className="flex justify-between border-b border-border/50 py-2">
            <span>{r.targetOrganization.name}: {r.reason}</span>
            <Badge>{r.status}</Badge>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function AdminObservabilityPage() {
  const query = useQuery({
    queryKey: ["admin-observability-overview"],
    queryFn: () =>
      apiFetch<{
        slos: Array<{
          name: string;
          target: number;
          current: number | null;
          unit: string;
          status: string;
          sampleCount: number;
          windowComplete: boolean;
        }>;
        alerts: {
          active: Array<{ id: string; name: string; severity: string; observedValue: number; threshold: number }>;
          resolvedHistory: Array<{ id: string; name: string; resolvedAt?: string }>;
        };
        errorGroups: Array<{ fingerprint: string; category: string; code: string; count: number; message: string }>;
        recentSpans: Array<{ traceId: string; spanId: string; name: string; durationMs: number; status: string }>;
      }>("/api/v1/admin/observability/overview"),
  });

  const d = query.data;
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <h1 className="font-serif text-xl font-semibold">Observability, SLOs, Traces &amp; Alerts</h1>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="space-y-2 text-xs">
          <h2 className="text-sm font-semibold">Service Level Objectives (SLOs)</h2>
          {(d?.slos ?? []).map((s) => (
            <div key={s.name} className="flex items-center justify-between border-b border-border/50 py-1.5">
              <div>
                <p className="font-medium">{s.name}</p>
                <p className="text-[11px] text-muted">
                  Current: {s.current ?? "Insufficient samples"} ({s.sampleCount} samples)
                </p>
              </div>
              <Badge variant={s.status === "BREACHING" ? "destructive" : s.status === "MEETING" ? "success" : "warning"}>
                {s.status}
              </Badge>
            </div>
          ))}
        </Card>

        <Card className="space-y-2 text-xs">
          <h2 className="text-sm font-semibold">Active Alerts ({d?.alerts.active.length ?? 0})</h2>
          {(d?.alerts.active ?? []).length === 0 ? (
            <p className="text-muted">No active alerts firing.</p>
          ) : (
            d?.alerts.active.map((a) => (
              <div key={a.id} className="flex items-center justify-between border-b border-border/50 py-1.5">
                <span>{a.name} ({a.observedValue} / {a.threshold})</span>
                <Badge variant="destructive">{a.severity}</Badge>
              </div>
            ))
          )}
        </Card>
      </div>

      <Card className="space-y-2 text-xs">
        <h2 className="text-sm font-semibold">Fingerprinted Error Groups ({d?.errorGroups.length ?? 0})</h2>
        {(d?.errorGroups ?? []).map((e) => (
          <div key={e.fingerprint} className="flex items-center justify-between border-b border-border/50 py-1.5 font-mono">
            <span>[{e.category}] {e.code}: {e.message}</span>
            <Badge>{e.count}x</Badge>
          </div>
        ))}
      </Card>

      <Card className="space-y-2 text-xs">
        <h2 className="text-sm font-semibold">Recent Distributed Trace Spans ({d?.recentSpans.length ?? 0})</h2>
        {(d?.recentSpans ?? []).map((sp) => (
          <div key={sp.spanId} className="flex items-center justify-between border-b border-border/50 py-1.5 font-mono">
            <span>{sp.name} (trace {sp.traceId.slice(0, 12)}…)</span>
            <span>{sp.durationMs}ms · {sp.status}</span>
          </div>
        ))}
      </Card>
    </div>
  );
}
