import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Building2,
  MailPlus,
  RotateCcw,
  ShieldAlert,
  Trash2,
  UserCheck,
  Users,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

interface OrgSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: "ACTIVE" | "SUSPENDED";
  readonly roleKey: string;
}

interface OrgMember {
  readonly id: string;
  readonly status: "ACTIVE" | "SUSPENDED";
  readonly user: { readonly id: string; readonly email: string; readonly displayName: string };
  readonly role: { readonly id: string; readonly key: string; readonly name: string };
}

interface OrgInvitation {
  readonly id: string;
  readonly email: string;
  readonly roleKey: string;
  readonly status: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED";
  readonly expiresAt: string;
}

interface WorkspaceMember {
  readonly id: string;
  readonly role: "OWNER" | "ADMIN" | "EDITOR" | "VIEWER";
  readonly user: { readonly id: string; readonly email: string; readonly displayName: string };
}

export function OrganizationSettingsPage() {
  const { activeWorkspace, reloadSession } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"MEMBER" | "ADMIN" | "BILLING_ADMIN">("MEMBER");
  const [lastInviteToken, setLastInviteToken] = useState<string | null>(null);
  const [wsTargetUserId, setWsTargetUserId] = useState("");
  const [wsRole, setWsRole] = useState<"OWNER" | "ADMIN" | "EDITOR" | "VIEWER">("EDITOR");

  const orgsQuery = useQuery({
    queryKey: ["organizations"],
    queryFn: () => apiFetch<{ organizations: OrgSummary[] }>("/api/v1/organizations"),
  });

  const orgs = orgsQuery.data?.organizations ?? [];
  const activeOrgId = selectedOrgId || activeWorkspace?.organizationId || orgs[0]?.id || "";
  const activeOrg = orgs.find((o) => o.id === activeOrgId) ?? null;

  const membersQuery = useQuery({
    queryKey: ["org-members", activeOrgId],
    enabled: Boolean(activeOrgId),
    queryFn: () =>
      apiFetch<{ members: OrgMember[] }>(`/api/v1/organizations/${activeOrgId}/members`),
  });

  const invitationsQuery = useQuery({
    queryKey: ["org-invitations", activeOrgId],
    enabled: Boolean(activeOrgId && (activeOrg?.roleKey === "OWNER" || activeOrg?.roleKey === "ADMIN")),
    queryFn: () =>
      apiFetch<{ invitations: OrgInvitation[] }>(
        `/api/v1/organizations/${activeOrgId}/invitations`,
      ),
  });

  const wsMembersQuery = useQuery({
    queryKey: ["ws-members", activeWorkspace?.id],
    enabled: Boolean(activeWorkspace && activeWorkspace.type === "ORGANIZATION"),
    queryFn: () =>
      apiFetch<{ members: WorkspaceMember[] }>(
        `/api/v1/workspaces/${activeWorkspace!.id}/members`,
      ),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ rawToken: string }>(`/api/v1/organizations/${activeOrgId}/invitations`, {
        method: "POST",
        body: { email: inviteEmail.trim(), roleKey: inviteRole },
      }),
    onSuccess: (data) => {
      setInviteEmail("");
      setLastInviteToken(data.rawToken);
      qc.invalidateQueries({ queryKey: ["org-invitations", activeOrgId] });
      toast({ title: "Invitation created (copy token — no outbound SMTP configured).", variant: "success" });
    },
    onError: (err: Error) =>
      toast({ title: err instanceof ApiError ? err.message : err.message, variant: "error" }),
  });

  const revokeInviteMutation = useMutation({
    mutationFn: (invitationId: string) =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/invitations/${invitationId}/revoke`, {
        method: "POST",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["org-invitations", activeOrgId] });
      toast({ title: "Invitation revoked.", variant: "info" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const updateMemberRoleMutation = useMutation({
    mutationFn: ({ memberId, roleKey }: { memberId: string; roleKey: string }) =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/members/${memberId}`, {
        method: "PATCH",
        body: { roleKey },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["org-members", activeOrgId] });
      toast({ title: "Member role updated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const removeMemberMutation = useMutation({
    mutationFn: (memberId: string) =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/members/${memberId}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["org-members", activeOrgId] });
      toast({ title: "Member removed.", variant: "info" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const transferMutation = useMutation({
    mutationFn: (targetUserId: string) =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/ownership-transfers`, {
        method: "POST",
        body: { targetUserId },
      }),
    onSuccess: () => {
      toast({ title: "Ownership transfer initiated. Recipient must accept.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const toggleSuspendMutation = useMutation({
    mutationFn: (suspend: boolean) =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/${suspend ? "suspend" : "reactivate"}`, {
        method: "POST",
        body: suspend ? { reason: "Administrative suspension" } : undefined,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["organizations"] });
      await reloadSession();
      toast({ title: "Organization status updated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const addWsMemberMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/workspaces/${activeWorkspace!.id}/members`, {
        method: "POST",
        body: { userId: wsTargetUserId, role: wsRole },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ws-members", activeWorkspace?.id] });
      toast({ title: "Workspace member updated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const archiveWorkspaceMutation = useMutation({
    mutationFn: (archive: boolean) =>
      apiFetch(
        `/api/v1/workspaces/${activeWorkspace!.id}/${archive ? "archive" : "restore"}`,
        { method: "POST" },
      ),
    onSuccess: async () => {
      await reloadSession();
      toast({ title: "Workspace lifecycle updated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const canAdmin = activeOrg?.roleKey === "OWNER" || activeOrg?.roleKey === "ADMIN";
  const isOwner = activeOrg?.roleKey === "OWNER";
  const members = membersQuery.data?.members ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div>
            <h1 className="font-serif text-2xl font-semibold text-foreground">
              Enterprise Organization &amp; Workspace Governance
            </h1>
            <p className="text-sm text-muted">
              Manage organization roles, cryptographic invitations, workspace access, ownership transfer, and lifecycle controls.
            </p>
          </div>
          {orgs.length > 0 && (
            <select
              value={activeOrgId}
              onChange={(e) => setSelectedOrgId(e.target.value)}
              className="h-9 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground"
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.roleKey} · {o.status})
                </option>
              ))}
            </select>
          )}
        </header>

        {!activeOrg ? (
          <Card className="p-6 text-center text-sm text-muted">
            No organization memberships found. Create an organization in Account Settings to manage team roles and invitations.
          </Card>
        ) : (
          <>
            <Card className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Building2 className="h-5 w-5 text-accent" />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">{activeOrg.name}</span>
                    <Badge variant={activeOrg.status === "ACTIVE" ? "accent" : "default"}>
                      {activeOrg.status}
                    </Badge>
                    <Badge>{activeOrg.roleKey}</Badge>
                  </div>
                  <p className="text-xs text-muted">Slug: {activeOrg.slug}</p>
                </div>
              </div>
              {isOwner && (
                <Button
                  size="sm"
                  variant={activeOrg.status === "ACTIVE" ? "destructive" : "default"}
                  onClick={() => toggleSuspendMutation.mutate(activeOrg.status === "ACTIVE")}
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {activeOrg.status === "ACTIVE" ? "Suspend Organization" : "Reactivate Organization"}
                </Button>
              )}
            </Card>

            {canAdmin && (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <MailPlus className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">Invite Organization Member</h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Input
                    type="email"
                    placeholder="colleague@company.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    className="min-w-[220px] flex-1"
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) =>
                      setInviteRole(e.target.value as "MEMBER" | "ADMIN" | "BILLING_ADMIN")
                    }
                    className="h-9 rounded-lg border border-border bg-surface px-2.5 text-xs"
                  >
                    <option value="MEMBER">MEMBER</option>
                    <option value="ADMIN">ADMIN</option>
                    <option value="BILLING_ADMIN">BILLING_ADMIN</option>
                  </select>
                  <Button
                    size="sm"
                    disabled={!inviteEmail.trim() || inviteMutation.isPending}
                    onClick={() => inviteMutation.mutate()}
                  >
                    Send Invitation
                  </Button>
                </div>

                {lastInviteToken && (
                  <div className="rounded-lg border border-border bg-surface-muted/50 p-2.5 text-xs">
                    <p className="font-semibold text-foreground">
                      One-time Invitation Link (no SMTP configured — share securely):
                    </p>
                    <code className="mt-1 block break-all font-mono text-[11px] text-accent">
                      /invitations/{lastInviteToken}
                    </code>
                  </div>
                )}

                {(invitationsQuery.data?.invitations ?? []).length > 0 && (
                  <ul className="divide-y divide-border rounded-lg border border-border text-xs">
                    {(invitationsQuery.data?.invitations ?? []).map((inv) => (
                      <li key={inv.id} className="flex items-center justify-between px-3 py-2">
                        <div>
                          <span className="font-medium">{inv.email}</span> ·{" "}
                          <span className="text-muted">{inv.roleKey}</span> ·{" "}
                          <Badge>{inv.status}</Badge>
                        </div>
                        {inv.status === "PENDING" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => revokeInviteMutation.mutate(inv.id)}
                          >
                            Revoke
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}

            <Card className="space-y-3">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-semibold">Organization Members ({members.length})</h2>
              </div>
              <ul className="divide-y divide-border rounded-lg border border-border text-xs">
                {members.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div>
                      <p className="font-medium text-foreground">{m.user.displayName}</p>
                      <p className="text-[11px] text-muted">{m.user.email}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge>{m.role.key}</Badge>
                      {canAdmin && m.role.key !== "OWNER" && (
                        <>
                          <select
                            value={m.role.key}
                            onChange={(e) =>
                              updateMemberRoleMutation.mutate({
                                memberId: m.id,
                                roleKey: e.target.value,
                              })
                            }
                            className="h-7 rounded border border-border bg-surface px-2 text-[11px]"
                          >
                            <option value="ADMIN">ADMIN</option>
                            <option value="BILLING_ADMIN">BILLING_ADMIN</option>
                            <option value="MEMBER">MEMBER</option>
                            <option value="VIEWER">VIEWER</option>
                          </select>
                          {isOwner && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => transferMutation.mutate(m.user.id)}
                            >
                              <UserCheck className="h-3 w-3" />
                              Transfer Owner
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => removeMemberMutation.mutate(m.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-red-500" />
                          </Button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>

            {activeWorkspace && activeWorkspace.type === "ORGANIZATION" && (
              <Card className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">
                    Workspace Access &amp; Lifecycle — {activeWorkspace.name}
                  </h2>
                  {canAdmin && (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => archiveWorkspaceMutation.mutate(true)}
                      >
                        <Archive className="h-3.5 w-3.5" />
                        Archive Workspace
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => archiveWorkspaceMutation.mutate(false)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Restore
                      </Button>
                    </div>
                  )}
                </div>

                {canAdmin && (
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={wsTargetUserId}
                      onChange={(e) => setWsTargetUserId(e.target.value)}
                      className="h-9 flex-1 rounded-lg border border-border bg-surface px-2.5 text-xs"
                    >
                      <option value="">Select org member to assign workspace role...</option>
                      {members.map((m) => (
                        <option key={m.user.id} value={m.user.id}>
                          {m.user.displayName} ({m.user.email})
                        </option>
                      ))}
                    </select>
                    <select
                      value={wsRole}
                      onChange={(e) =>
                        setWsRole(e.target.value as "OWNER" | "ADMIN" | "EDITOR" | "VIEWER")
                      }
                      className="h-9 rounded-lg border border-border bg-surface px-2.5 text-xs"
                    >
                      <option value="OWNER">OWNER</option>
                      <option value="ADMIN">ADMIN</option>
                      <option value="EDITOR">EDITOR</option>
                      <option value="VIEWER">VIEWER</option>
                    </select>
                    <Button
                      size="sm"
                      disabled={!wsTargetUserId || addWsMemberMutation.isPending}
                      onClick={() => addWsMemberMutation.mutate()}
                    >
                      Assign Role
                    </Button>
                  </div>
                )}

                <ul className="divide-y divide-border rounded-lg border border-border text-xs">
                  {(wsMembersQuery.data?.members ?? []).map((wm) => (
                    <li key={wm.id} className="flex items-center justify-between px-3 py-2">
                      <span>
                        {wm.user.displayName} ({wm.user.email})
                      </span>
                      <Badge>{wm.role}</Badge>
                    </li>
                  ))}
                  {(wsMembersQuery.data?.members ?? []).length === 0 && (
                    <li className="px-3 py-2 text-muted">
                      No explicit workspace-level overrides yet (organization-wide roles apply).
                    </li>
                  )}
                </ul>
              </Card>
            )}
          </>
        )}
      </div>
    </div>
  );
}
