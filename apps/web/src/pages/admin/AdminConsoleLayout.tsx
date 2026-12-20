import { NavLink, Outlet, Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Bot,
  Building2,
  Cpu,
  CreditCard,
  FileSearch,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  ServerCog,
  Settings,
  ShieldAlert,
  Users,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { Badge, Card } from "@/components/ui/Badge";

export interface AdminMeResponse {
  readonly userId: string;
  readonly roleKey: string;
  readonly permissions: readonly string[];
}

const NAV_ITEMS = [
  { to: "/admin", label: "Dashboard", perm: "platform.dashboard.read", icon: LayoutDashboard, end: true },
  { to: "/admin/observability", label: "Observability & SLOs", perm: "platform.dashboard.read", icon: Activity },
  { to: "/admin/organizations", label: "Organizations", perm: "platform.organizations.read", icon: Building2 },
  { to: "/admin/users", label: "Users", perm: "platform.users.read", icon: Users },
  { to: "/admin/billing", label: "Billing", perm: "platform.billing.read", icon: CreditCard },
  { to: "/admin/usage", label: "Usage & Quotas", perm: "platform.usage.read", icon: BarChart3 },
  { to: "/admin/providers", label: "Providers & Models", perm: "platform.providers.read", icon: Cpu },
  { to: "/admin/agents", label: "Agents & Workflows", perm: "platform.agents.read", icon: Bot },
  { to: "/admin/jobs", label: "Background Jobs", perm: "platform.jobs.read", icon: ServerCog },
  { to: "/admin/security", label: "Security Events", perm: "platform.security.read", icon: ShieldAlert },
  { to: "/admin/audit", label: "Audit Logs", perm: "platform.audit.read", icon: FileSearch },
  { to: "/admin/support-access", label: "Support Access", perm: "platform.security.read", icon: LockKeyhole },
  { to: "/admin/roles", label: "Platform Roles", perm: "platform.admins.manage", icon: KeyRound },
  { to: "/admin/config", label: "Configuration", perm: "platform.config.read", icon: Settings },
] as const;

export function AdminConsoleLayout() {
  const meQuery = useQuery({
    queryKey: ["admin-me"],
    retry: false,
    queryFn: () => apiFetch<AdminMeResponse>("/api/v1/admin/me"),
  });

  if (meQuery.isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-sm text-muted">
        Verifying platform operator identity &amp; MFA assurance...
      </div>
    );
  }

  if (meQuery.isError || !meQuery.data) {
    const errMsg =
      meQuery.error instanceof ApiError
        ? meQuery.error.message
        : "Platform administrator privileges and an MFA-verified session are required.";
    return (
      <div className="flex h-screen items-center justify-center bg-background p-4">
        <Card className="max-w-md space-y-4">
          <div className="flex items-center gap-2 text-destructive">
            <Activity className="h-5 w-5" />
            <h1 className="font-serif text-lg font-semibold">Platform Access Denied</h1>
          </div>
          <p className="text-xs text-muted">{errMsg}</p>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to Workspace
          </Link>
        </Card>
      </div>
    );
  }

  const perms = new Set(meQuery.data.permissions);
  const visibleItems = NAV_ITEMS.filter((item) => perms.has(item.perm));

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-card/60">
        <div className="border-b border-border px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="font-serif text-base font-semibold">Platform Console</span>
            <Badge variant="accent">{meQuery.data.roleKey}</Badge>
          </div>
          <Link
            to="/"
            className="mt-2 inline-flex items-center gap-1 text-xs text-muted hover:text-foreground"
          >
            <ArrowLeft className="h-3 w-3" /> Back to Workspace
          </Link>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={"end" in item ? item.end : false}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                    isActive
                      ? "bg-accent/15 text-foreground"
                      : "text-muted hover:bg-muted/15 hover:text-foreground"
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </NavLink>
            );
          })}
        </nav>
      </aside>
      <main className="flex-1 overflow-y-auto p-6 lg:p-8">
        <Outlet context={meQuery.data} />
      </main>
    </div>
  );
}
