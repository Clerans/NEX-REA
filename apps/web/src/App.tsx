import { Suspense, lazy } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "@/lib/auth";
import { ThemeProvider } from "@/lib/theme";
import { ToastProvider } from "@/lib/toast";
import { AppShell } from "@/components/AppShell";
import { ErrorBoundary, RouteLoadingFallback } from "@/components/ErrorBoundary";
import { ProtectedRoute } from "@/components/ProtectedRoute";

const LoginPage = lazy(() => import("@/pages/LoginPage").then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() =>
  import("@/pages/RegisterPage").then((m) => ({ default: m.RegisterPage })),
);
const ChatWorkspacePage = lazy(() =>
  import("@/pages/ChatWorkspacePage").then((m) => ({ default: m.ChatWorkspacePage })),
);
const ProjectsPage = lazy(() =>
  import("@/pages/ProjectsPage").then((m) => ({ default: m.ProjectsPage })),
);
const ProjectDetailPage = lazy(() =>
  import("@/pages/ProjectDetailPage").then((m) => ({ default: m.ProjectDetailPage })),
);
const ArtifactsLibraryPage = lazy(() =>
  import("@/pages/ArtifactsLibraryPage").then((m) => ({ default: m.ArtifactsLibraryPage })),
);
const ModelHubPage = lazy(() =>
  import("@/pages/ModelHubPage").then((m) => ({ default: m.ModelHubPage })),
);
const UsagePage = lazy(() => import("@/pages/UsagePage").then((m) => ({ default: m.UsagePage })));
const AccountSettingsPage = lazy(() =>
  import("@/pages/AccountSettingsPage").then((m) => ({ default: m.AccountSettingsPage })),
);
const AgentsPage = lazy(() => import("@/pages/AgentsPage").then((m) => ({ default: m.AgentsPage })));
const McpServersPage = lazy(() =>
  import("@/pages/McpServersPage").then((m) => ({ default: m.McpServersPage })),
);
const ToolsPage = lazy(() => import("@/pages/ToolsPage").then((m) => ({ default: m.ToolsPage })));
const ApprovalsPage = lazy(() =>
  import("@/pages/ApprovalsPage").then((m) => ({ default: m.ApprovalsPage })),
);
const AgentStudioPage = lazy(() =>
  import("@/pages/AgentStudioPage").then((m) => ({ default: m.AgentStudioPage })),
);
const AgentProfilesPage = lazy(() =>
  import("@/pages/AgentProfilesPage").then((m) => ({ default: m.AgentProfilesPage })),
);
const ResearchPage = lazy(() =>
  import("@/pages/ResearchPage").then((m) => ({ default: m.ResearchPage })),
);
const CodingWorkspacePage = lazy(() =>
  import("@/pages/CodingWorkspacePage").then((m) => ({ default: m.CodingWorkspacePage })),
);
const WorkflowBuilderPage = lazy(() =>
  import("@/pages/WorkflowBuilderPage").then((m) => ({ default: m.WorkflowBuilderPage })),
);
const SchedulesPage = lazy(() =>
  import("@/pages/SchedulesPage").then((m) => ({ default: m.SchedulesPage })),
);
const OrganizationSettingsPage = lazy(() =>
  import("@/pages/OrganizationSettingsPage").then((m) => ({ default: m.OrganizationSettingsPage })),
);
const InvitationAcceptPage = lazy(() =>
  import("@/pages/InvitationAcceptPage").then((m) => ({ default: m.InvitationAcceptPage })),
);
const BillingPage = lazy(() =>
  import("@/pages/BillingPage").then((m) => ({ default: m.BillingPage })),
);
const OnboardingPage = lazy(() =>
  import("@/pages/OnboardingPage").then((m) => ({ default: m.OnboardingPage })),
);
const AdminConsoleLayout = lazy(() =>
  import("@/pages/admin/AdminConsoleLayout").then((m) => ({ default: m.AdminConsoleLayout })),
);
const AdminDashboardPage = lazy(() =>
  import("@/pages/admin/AdminDashboardPage").then((m) => ({ default: m.AdminDashboardPage })),
);
const AdminOrganizationsPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminOrganizationsPage })),
);
const AdminOrganizationDetailPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminOrganizationDetailPage })),
);
const AdminUsersPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminUsersPage })),
);
const AdminUserDetailPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminUserDetailPage })),
);
const AdminBillingPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminBillingPage })),
);
const AdminUsagePage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminUsagePage })),
);
const AdminProvidersPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminProvidersPage })),
);
const AdminAgentsPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminAgentsPage })),
);
const AdminJobsPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminJobsPage })),
);
const AdminSecurityPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminSecurityPage })),
);
const AdminAuditLogsPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminAuditLogsPage })),
);
const AdminConfigurationPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminConfigurationPage })),
);
const AdminPlatformRolesPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminPlatformRolesPage })),
);
const AdminSupportAccessPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminSupportAccessPage })),
);
const AdminObservabilityPage = lazy(() =>
  import("@/pages/admin/AdminGovernancePages").then((m) => ({ default: m.AdminObservabilityPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AuthProvider>
            <BrowserRouter>
              <ErrorBoundary>
                <Suspense fallback={<RouteLoadingFallback />}>
                  <Routes>
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/register" element={<RegisterPage />} />

                    <Route
                      path="/"
                      element={
                        <ProtectedRoute>
                          <AppShell />
                        </ProtectedRoute>
                      }
                    >
                      <Route
                        index
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading chat..." />}>
                            <ChatWorkspacePage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="c/:conversationId"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading thread..." />}>
                            <ChatWorkspacePage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="projects"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading projects..." />}>
                            <ProjectsPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="projects/:projectId"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading project..." />}>
                            <ProjectDetailPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="artifacts"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading artifacts..." />}>
                            <ArtifactsLibraryPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="models"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading Model Hub..." />}>
                            <ModelHubPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="usage"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading usage ledger..." />}>
                            <UsagePage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="settings"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading settings..." />}>
                            <AccountSettingsPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="agents"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading agents..." />}>
                            <AgentsPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="mcp"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading MCP servers..." />}>
                            <McpServersPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="tools"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading tools..." />}>
                            <ToolsPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="approvals"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading approvals..." />}>
                            <ApprovalsPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="agent-studio"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading Agent Studio..." />}>
                            <AgentStudioPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="agent-profiles"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading profiles..." />}>
                            <AgentProfilesPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="research"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading research..." />}>
                            <ResearchPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="coding"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading coding workspace..." />}>
                            <CodingWorkspacePage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="workflows"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading workflows..." />}>
                            <WorkflowBuilderPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="schedules"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading schedules..." />}>
                            <SchedulesPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="organization"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading organization..." />}>
                            <OrganizationSettingsPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="invitations/:token"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading invitation..." />}>
                            <InvitationAcceptPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="billing"
                        element={
                          <Suspense fallback={<RouteLoadingFallback label="Loading billing..." />}>
                            <BillingPage />
                          </Suspense>
                        }
                      />
                      <Route
                        path="onboarding"
                        element={
                          <Suspense
                            fallback={<RouteLoadingFallback label="Loading onboarding..." />}
                          >
                            <OnboardingPage />
                          </Suspense>
                        }
                      />
                    </Route>

                    <Route
                      path="/admin"
                      element={
                        <ProtectedRoute>
                          <AdminConsoleLayout />
                        </ProtectedRoute>
                      }
                    >
                      <Route index element={<AdminDashboardPage />} />
                      <Route path="observability" element={<AdminObservabilityPage />} />
                      <Route path="organizations" element={<AdminOrganizationsPage />} />
                      <Route path="organizations/:orgId" element={<AdminOrganizationDetailPage />} />
                      <Route path="users" element={<AdminUsersPage />} />
                      <Route path="users/:userId" element={<AdminUserDetailPage />} />
                      <Route path="billing" element={<AdminBillingPage />} />
                      <Route path="usage" element={<AdminUsagePage />} />
                      <Route path="providers" element={<AdminProvidersPage />} />
                      <Route path="agents" element={<AdminAgentsPage />} />
                      <Route path="jobs" element={<AdminJobsPage />} />
                      <Route path="security" element={<AdminSecurityPage />} />
                      <Route path="audit" element={<AdminAuditLogsPage />} />
                      <Route path="config" element={<AdminConfigurationPage />} />
                      <Route path="roles" element={<AdminPlatformRolesPage />} />
                      <Route path="support-access" element={<AdminSupportAccessPage />} />
                    </Route>

                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </ErrorBoundary>
            </BrowserRouter>
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
export default App;
