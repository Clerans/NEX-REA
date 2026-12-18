import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { Building2, LogOut, Palette, ShieldCheck, UserCheck } from "lucide-react";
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

  const [orgName, setOrgName] = useState("");
  const [wsName, setWsName] = useState("");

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
