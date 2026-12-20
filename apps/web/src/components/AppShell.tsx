import { useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Outlet, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  Bot,
  Boxes,
  CalendarClock,
  Code2,
  Cpu,
  CreditCard,
  FolderKanban,
  GitBranch,
  Globe,
  LogOut,
  Menu,
  MessageSquarePlus,
  MessagesSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useTheme } from "@/lib/theme";
import type { ConversationItem } from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function AppShell() {
  const { user, workspaces, activeWorkspaceId, setActiveWorkspaceId, logout } = useAuth();
  const { resolvedTheme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const { conversationId } = useParams<{ conversationId?: string }>();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const conversationsQuery = useQuery({
    queryKey: ["conversations", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ conversations: ConversationItem[] }>(
        `/api/v1/workspaces/${activeWorkspaceId}/conversations`,
      ),
  });

  const filteredConversations = useMemo(() => {
    const list = conversationsQuery.data?.conversations ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversationsQuery.data?.conversations, searchQuery]);

  // Global keyboard shortcuts: Cmd/Ctrl+K (search), Cmd/Ctrl+B (toggle sidebar), Cmd/Ctrl+Shift+O (new chat)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSidebarOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 20);
      } else if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        navigate("/");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  const handleSignOut = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
      isActive
        ? "bg-accent/12 text-accent"
        : "text-muted hover:bg-surface-muted hover:text-foreground"
    }`;

  const sidebarContent = (
    <div className="flex h-full flex-col bg-surface-muted/50">
      {/* Brand + Collapse */}
      <div className="flex items-center justify-between border-b border-border px-3.5 py-3">
        <Link to="/" className="flex items-center gap-2" onClick={() => setMobileMenuOpen(false)}>
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="font-serif text-sm font-semibold tracking-tight text-foreground">
            NEXVISION AI
          </span>
        </Link>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`}
            title="Toggle theme"
          >
            {resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSidebarOpen(false)}
            className="hidden lg:inline-flex"
            aria-label="Collapse sidebar"
          >
            <PanelLeftClose className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Workspace Selector */}
      <div className="border-b border-border px-3 py-2.5">
        <label htmlFor="workspace-switcher" className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
          Active Workspace
        </label>
        <select
          id="workspace-switcher"
          value={activeWorkspaceId ?? ""}
          onChange={(e) => {
            setActiveWorkspaceId(e.target.value);
            navigate("/");
          }}
          className="h-8 w-full rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground"
        >
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name} ({ws.type === "PERSONAL" ? "Personal" : "Org"})
            </option>
          ))}
        </select>
      </div>

      {/* Primary Actions */}
      <div className="space-y-2 px-3 py-3">
        <Button
          variant="default"
          className="w-full justify-start"
          onClick={() => {
            setMobileMenuOpen(false);
            navigate("/");
          }}
        >
          <MessageSquarePlus className="h-4 w-4" />
          New conversation
        </Button>

        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted" />
          <Input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats (Ctrl+K)"
            aria-label="Search conversations"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      {/* Section Nav */}
      <nav aria-label="Primary sections" className="grid grid-cols-2 gap-1 px-3 pb-2">
        <NavLink to="/" end className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <MessagesSquare className="h-3.5 w-3.5" />
          Chat
        </NavLink>
        <NavLink to="/projects" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <FolderKanban className="h-3.5 w-3.5" />
          Projects
        </NavLink>
        <NavLink to="/agents" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Bot className="h-3.5 w-3.5" />
          Agents
        </NavLink>
        <NavLink to="/agent-studio" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <GitBranch className="h-3.5 w-3.5" />
          Studio
        </NavLink>
        <NavLink to="/research" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Globe className="h-3.5 w-3.5" />
          Research
        </NavLink>
        <NavLink to="/coding" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Code2 className="h-3.5 w-3.5" />
          Coding
        </NavLink>
        <NavLink to="/workflows" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Workflow className="h-3.5 w-3.5" />
          Workflows
        </NavLink>
        <NavLink to="/schedules" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <CalendarClock className="h-3.5 w-3.5" />
          Schedules
        </NavLink>
        <NavLink to="/mcp" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Plug className="h-3.5 w-3.5" />
          MCP Servers
        </NavLink>
        <NavLink to="/tools" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Wrench className="h-3.5 w-3.5" />
          Tools
        </NavLink>
        <NavLink to="/approvals" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <ShieldCheck className="h-3.5 w-3.5" />
          Approvals
        </NavLink>
        <NavLink to="/artifacts" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Boxes className="h-3.5 w-3.5" />
          Artifacts
        </NavLink>
        <NavLink to="/models" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Cpu className="h-3.5 w-3.5" />
          Model Hub
        </NavLink>
        <NavLink to="/usage" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <BarChart3 className="h-3.5 w-3.5" />
          Usage
        </NavLink>
        <NavLink to="/billing" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <CreditCard className="h-3.5 w-3.5" />
          Billing
        </NavLink>
        <NavLink to="/onboarding" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Sparkles className="h-3.5 w-3.5" />
          Setup Guide
        </NavLink>
        <NavLink to="/settings" className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
          <Settings className="h-3.5 w-3.5" />
          Settings
        </NavLink>
      </nav>

      {/* Conversation History */}
      <div className="flex-1 overflow-y-auto border-t border-border px-2 py-2.5">
        <p className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
          Recent Conversations
        </p>
        {filteredConversations.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted">
            {searchQuery ? "No matching conversations." : "Start a conversation to see history here."}
          </p>
        ) : (
          <ul className="space-y-0.5">
            {filteredConversations.map((conv) => {
              const active = conv.id === conversationId;
              return (
                <li key={conv.id}>
                  <Link
                    to={`/c/${conv.id}`}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`block truncate rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                      active
                        ? "bg-surface font-medium text-foreground shadow-xs"
                        : "text-muted hover:bg-surface/70 hover:text-foreground"
                    }`}
                    title={conv.title}
                  >
                    {conv.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* User Footer */}
      <div className="flex items-center justify-between border-t border-border px-3 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-foreground">{user?.displayName}</p>
          <p className="truncate text-[11px] text-muted">{user?.email}</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => void handleSignOut()}
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut className="h-4 w-4 text-muted" />
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      {/* Desktop Sidebar */}
      {sidebarOpen && (
        <aside className="hidden w-72 shrink-0 border-r border-border lg:block">
          {sidebarContent}
        </aside>
      )}

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full w-72 border-r border-border bg-surface shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar when sidebar collapsed or on mobile */}
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface/60 px-3 lg:hidden">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
          >
            <Menu className="h-4 w-4" />
          </Button>
          <span className="font-serif text-sm font-semibold">NEXVISION AI</span>
          <Button variant="ghost" size="icon" onClick={toggleTheme} aria-label="Toggle theme">
            {resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </header>

        {!sidebarOpen && (
          <div className="fixed top-2.5 left-2.5 z-30 hidden lg:block">
            <Button
              variant="outline"
              size="icon"
              onClick={() => setSidebarOpen(true)}
              aria-label="Expand sidebar"
              className="bg-surface shadow-xs"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
