import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  KeyRound,
  Laptop,
  LogOut,
  MailCheck,
  Palette,
  ShieldCheck,
  Trash2,
  UserCheck,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useTheme } from "@/lib/theme";
import { useToast } from "@/lib/toast";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function AccountSettingsPage() {
  const { user, activeWorkspace, workspaces, reloadSession, logoutAll } = useAuth();
  const { theme, setTheme } = useTheme();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [orgName, setOrgName] = useState("");
  const [wsName, setWsName] = useState("");
  const [enrollData, setEnrollData] = useState<{ manualSecret: string; otpauthUri: string } | null>(
    null,
  );
  const [confirmTotp, setConfirmTotp] = useState("");
  const [recoveryCodesOnce, setRecoveryCodesOnce] = useState<readonly string[] | null>(null);
  const [stepUpPassword, setStepUpPassword] = useState("");
  const [stepUpTotp, setStepUpTotp] = useState("");

  const securityQuery = useQuery({
    queryKey: ["auth-security"],
    queryFn: () =>
      apiFetch<{
        user: { emailVerifiedAt: string | null } | null;
        mfa: {
          status: string;
          remainingRecoveryCodes: number;
          enforcedByOrganization: boolean;
        };
        session: { assuranceLevel: string; activeSessionCount: number };
      }>("/api/v1/auth/security"),
  });

  const sessionsQuery = useQuery({
    queryKey: ["auth-sessions"],
    queryFn: () =>
      apiFetch<{
        sessions: Array<{
          id: string;
          isCurrent: boolean;
          assuranceLevel: string;
          deviceBrowser: string;
          deviceOs: string;
          deviceType: string;
          ipAddress: string | null;
          lastUsedAt: string;
        }>;
      }>("/api/v1/auth/sessions"),
  });

  const eventsQuery = useQuery({
    queryKey: ["auth-security-events"],
    queryFn: () =>
      apiFetch<{
        events: Array<{
          id: string;
          eventType: string;
          outcome: string;
          ipAddress: string | null;
          createdAt: string;
        }>;
      }>("/api/v1/auth/security/events?limit=10"),
  });

  const enrollMfaMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ manualSecret: string; otpauthUri: string }>("/api/v1/auth/mfa/enroll", {
        method: "POST",
      }),
    onSuccess: (data) => {
      setEnrollData(data);
      setRecoveryCodesOnce(null);
    },
    onError: (err) =>
      toast({
        title: err instanceof ApiError ? err.message : "Failed to start MFA enrollment",
        variant: "error",
      }),
  });

  const confirmMfaMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ recoveryCodes: string[] }>("/api/v1/auth/mfa/confirm", {
        method: "POST",
        body: { code: confirmTotp.trim() },
      }),
    onSuccess: (data) => {
      setEnrollData(null);
      setConfirmTotp("");
      setRecoveryCodesOnce(data.recoveryCodes);
      void queryClient.invalidateQueries({ queryKey: ["auth-security"] });
      void queryClient.invalidateQueries({ queryKey: ["auth-sessions"] });
      toast({ title: "TOTP MFA enabled", variant: "success" });
    },
    onError: (err) =>
      toast({
        title: err instanceof ApiError ? err.message : "Invalid TOTP code",
        variant: "error",
      }),
  });

  const disableMfaMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/auth/mfa/disable", {
        method: "POST",
        body: { currentPassword: stepUpPassword, totpCode: stepUpTotp || undefined },
      }),
    onSuccess: () => {
      setStepUpPassword("");
      setStepUpTotp("");
      void queryClient.invalidateQueries({ queryKey: ["auth-security"] });
      toast({ title: "MFA disabled", variant: "info" });
    },
    onError: (err) =>
      toast({
        title: err instanceof ApiError ? err.message : "Unable to disable MFA",
        variant: "error",
      }),
  });

  const revokeSessionMutation = useMutation({
    mutationFn: (sessionId: string) =>
      apiFetch<void>(`/api/v1/auth/sessions/${sessionId}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["auth-sessions"] });
      toast({ title: "Session revoked", variant: "info" });
    },
  });

  const revokeOthersMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ revokedCount: number }>("/api/v1/auth/sessions/revoke-others", {
        method: "POST",
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["auth-sessions"] });
      toast({ title: `Revoked ${res.revokedCount} other session(s)`, variant: "info" });
    },
  });

  const requestVerifyEmailMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ sent: boolean; alreadyVerified: boolean }>(
        "/api/v1/auth/email/verification/request",
        { method: "POST" },
      ),
    onSuccess: (res) => {
      toast({
        title: res.alreadyVerified ? "Email is already verified" : "Verification request recorded",
        variant: "success",
      });
    },
  });

  const createOrgMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/organizations", {
        method: "POST",
        body: { name: orgName.trim() },
      }),
    onSuccess: async () => {
      setOrgName("");
      await reloadSession();
      toast({ title: "Organization & default workspace created", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: "Unable to create organization",
        description: err instanceof ApiError ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const createWorkspaceMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/workspaces", {
        method: "POST",
        body: { type: "PERSONAL", name: wsName.trim() },
      }),
    onSuccess: async () => {
      setWsName("");
      await reloadSession();
      toast({ title: "Workspace created", variant: "success" });
    },
  });

  const handleRevokeAll = async () => {
    const count = await logoutAll();
    toast({ title: `Revoked ${count} session(s)`, variant: "info" });
    navigate("/login", { replace: true });
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
            Account &amp; Workspace Settings
          </h1>
          <p className="mt-1 text-sm text-muted">
            Session security uses HTTP-only refresh-token rotation; zero tokens are stored in localStorage.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <Card className="space-y-3">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold">Authenticated Identity</h2>
            </div>
            <div className="space-y-1 text-xs">
              <p>
                <span className="text-muted">Display Name:</span>{" "}
                <span className="font-medium text-foreground">{user?.displayName}</span>
              </p>
              <p>
                <span className="text-muted">Email:</span>{" "}
                <span className="font-medium text-foreground">{user?.email}</span>
              </p>
              <p>
                <span className="text-muted">Active Session ID:</span>{" "}
                <span className="font-mono text-[11px]">{user?.sessionId}</span>
              </p>
            </div>
            <div className="pt-2">
              <Button variant="destructive" size="sm" onClick={() => void handleRevokeAll()}>
                <LogOut className="h-3.5 w-3.5" />
                Revoke All Active Sessions
              </Button>
            </div>
          </Card>

          <Card className="space-y-3">
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold">Appearance</h2>
            </div>
            <p className="text-xs text-muted">Choose your preferred NEXVISION AI theme.</p>
            <div className="flex gap-2">
              {(["light", "dark", "system"] as const).map((opt) => (
                <Button
                  key={opt}
                  size="sm"
                  variant={theme === opt ? "default" : "outline"}
                  onClick={() => setTheme(opt)}
                >
                  {opt[0]?.toUpperCase() + opt.slice(1)}
                </Button>
              ))}
            </div>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <Card className="space-y-3">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold">Create Organization</h2>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (orgName.trim()) createOrgMutation.mutate();
              }}
              className="flex gap-2"
            >
              <Input
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Engineering Org"
              />
              <Button type="submit" size="sm" disabled={!orgName.trim() || createOrgMutation.isPending}>
                Create
              </Button>
            </form>
          </Card>

          <Card className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold">Create Personal Workspace</h2>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (wsName.trim()) createWorkspaceMutation.mutate();
              }}
              className="flex gap-2"
            >
              <Input
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                placeholder="Research Sandbox"
              />
              <Button type="submit" size="sm" disabled={!wsName.trim() || createWorkspaceMutation.isPending}>
                Create
              </Button>
            </form>
          </Card>
        </div>

        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold">Multi-Factor Authentication &amp; Email Verification</h2>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={securityQuery.data?.mfa.status === "ENABLED" ? "success" : "warning"}>
                MFA: {securityQuery.data?.mfa.status ?? "DISABLED"}
              </Badge>
              <Badge>Assurance: {securityQuery.data?.session.assuranceLevel ?? "PASSWORD_ONLY"}</Badge>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <MailCheck className="h-3.5 w-3.5 text-accent" />
              <span>
                Email Verification:{" "}
                {securityQuery.data?.user?.emailVerifiedAt ? "Verified" : "Unverified"}
              </span>
            </div>
            {!securityQuery.data?.user?.emailVerifiedAt && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => requestVerifyEmailMutation.mutate()}
                disabled={requestVerifyEmailMutation.isPending}
              >
                Request Verification
              </Button>
            )}
          </div>

          {securityQuery.data?.mfa.status !== "ENABLED" && !enrollData && (
            <Button size="sm" onClick={() => enrollMfaMutation.mutate()} disabled={enrollMfaMutation.isPending}>
              Enable TOTP Authenticator
            </Button>
          )}

          {enrollData && (
            <div className="space-y-3 rounded-lg border border-border bg-background/60 p-3 text-xs">
              <p className="font-medium text-foreground">
                Add this secret to your authenticator app (shown once):
              </p>
              <p className="break-all font-mono text-[11px] text-accent">{enrollData.manualSecret}</p>
              <div className="flex gap-2">
                <Input
                  value={confirmTotp}
                  onChange={(e) => setConfirmTotp(e.target.value)}
                  placeholder="Enter 6-digit TOTP code"
                />
                <Button
                  size="sm"
                  onClick={() => confirmMfaMutation.mutate()}
                  disabled={!confirmTotp.trim() || confirmMfaMutation.isPending}
                >
                  Confirm
                </Button>
              </div>
            </div>
          )}

          {recoveryCodesOnce && (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <p className="font-semibold text-foreground">
                Save these single-use recovery codes now — they will not be shown again:
              </p>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                {recoveryCodesOnce.map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
            </div>
          )}

          {securityQuery.data?.mfa.status === "ENABLED" && (
            <div className="space-y-2 rounded-lg border border-border/70 p-3 text-xs">
              <p className="text-muted">
                Remaining recovery codes: {securityQuery.data.mfa.remainingRecoveryCodes}
                {securityQuery.data.mfa.enforcedByOrganization
                  ? " (Required by Organization Policy)"
                  : ""}
              </p>
              {!securityQuery.data.mfa.enforcedByOrganization && (
                <div className="flex flex-wrap gap-2">
                  <Input
                    type="password"
                    value={stepUpPassword}
                    onChange={(e) => setStepUpPassword(e.target.value)}
                    placeholder="Current password"
                    className="max-w-xs"
                  />
                  <Input
                    value={stepUpTotp}
                    onChange={(e) => setStepUpTotp(e.target.value)}
                    placeholder="TOTP code"
                    className="max-w-[140px]"
                  />
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => disableMfaMutation.mutate()}
                    disabled={!stepUpPassword || disableMfaMutation.isPending}
                  >
                    Disable MFA
                  </Button>
                </div>
              )}
            </div>
          )}
        </Card>

        <Card className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Laptop className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold">Active Sessions</h2>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => revokeOthersMutation.mutate()}
              disabled={revokeOthersMutation.isPending}
            >
              Revoke Other Sessions
            </Button>
          </div>
          <ul className="divide-y divide-border rounded-xl border border-border text-xs">
            {(sessionsQuery.data?.sessions ?? []).map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div>
                  <span className="font-medium text-foreground">
                    {s.deviceBrowser} on {s.deviceOs}
                  </span>{" "}
                  <Badge>{s.assuranceLevel}</Badge>{" "}
                  {s.isCurrent && <Badge variant="accent">Current</Badge>}
                  <p className="text-[11px] text-muted">
                    IP: {s.ipAddress ?? "unknown"} · Last active:{" "}
                    {new Date(s.lastUsedAt).toLocaleString()}
                  </p>
                </div>
                {!s.isCurrent && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => revokeSessionMutation.mutate(s.id)}
                    disabled={revokeSessionMutation.isPending}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card className="space-y-3">
          <h2 className="text-sm font-semibold">Recent Security Events</h2>
          <ul className="divide-y divide-border rounded-xl border border-border text-xs">
            {(eventsQuery.data?.events ?? []).map((ev) => (
              <li key={ev.id} className="flex items-center justify-between px-3 py-2">
                <div>
                  <span className="font-mono font-medium">{ev.eventType}</span>{" "}
                  <Badge variant={ev.outcome === "SUCCESS" ? "success" : "destructive"}>
                    {ev.outcome}
                  </Badge>
                </div>
                <span className="text-[11px] text-muted">
                  {new Date(ev.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Your Workspaces ({workspaces.length})</h2>
            <Link to="/organization">
              <Button size="sm" variant="outline">
                <Building2 className="h-3.5 w-3.5" />
                Manage Organizations
              </Button>
            </Link>
          </div>
          <ul className="divide-y divide-border rounded-xl border border-border text-xs">
            {workspaces.map((w) => (
              <li key={w.id} className="flex items-center justify-between px-3 py-2.5">
                <div>
                  <span className="font-medium text-foreground">{w.name}</span>{" "}
                  <span className="font-mono text-[11px] text-muted">({w.slug})</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge>{w.type}</Badge>
                  {activeWorkspace?.id === w.id && <Badge variant="accent">Active</Badge>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
