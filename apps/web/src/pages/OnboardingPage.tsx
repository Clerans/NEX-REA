import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  Circle,
  Cpu,
  CreditCard,
  FolderKanban,
  KeyRound,
  Layers,
  MailCheck,
  MessageSquare,
  Rocket,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Users,
  Workflow,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

type JourneyType = "INDIVIDUAL" | "TEAM" | "ENTERPRISE";
type OnboardingStepId =
  | "account_security"
  | "organization_setup"
  | "workspace_setup"
  | "plan_review"
  | "provider_setup"
  | "first_interaction"
  | "team_invitations"
  | "feature_tour";

interface OnboardingStepItem {
  readonly id: OnboardingStepId;
  readonly title: string;
  readonly description: string;
  readonly optional: boolean;
  readonly completed: boolean;
  readonly skipped: boolean;
}

interface OnboardingStatusResponse {
  readonly progress: {
    readonly id: string;
    readonly userId: string;
    readonly journeyType: JourneyType;
    readonly status: string;
    readonly currentStep: OnboardingStepId;
    readonly completedSteps: ReadonlyArray<string>;
    readonly skippedSteps: ReadonlyArray<string>;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  };
  readonly domainSignals: {
    readonly emailVerified: boolean;
    readonly mfaEnabled: boolean;
    readonly organizationMfaRequired: boolean;
    readonly securitySatisfied: boolean;
    readonly organizationCount: number;
    readonly workspaceCount: number;
    readonly configuredProviderCount: number;
    readonly firstCompletedGenerationId: string | null;
    readonly firstInteractionAt: string | null;
  };
  readonly organizations: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly status: string;
    readonly roleKey: string;
  }>;
  readonly workspaces: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly type: string;
    readonly status: string;
    readonly organizationId: string | null;
  }>;
  readonly configuredProviders: ReadonlyArray<{
    readonly id: string;
    readonly workspaceId: string;
    readonly label: string;
    readonly keyMask: string;
    readonly lastVerifiedAt: string | null;
    readonly provider: { readonly slug: string; readonly displayName: string };
  }>;
  readonly steps: ReadonlyArray<OnboardingStepItem>;
}

interface PlanItem {
  readonly id: string;
  readonly slug: string;
  readonly tier: string;
  readonly name: string;
  readonly description: string;
  readonly trialDays: number;
  readonly prices: ReadonlyArray<{
    readonly id: string;
    readonly interval: string;
    readonly currency: string;
    readonly unitAmountMinor: string | null;
  }>;
}

export function OnboardingPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeStep, setActiveStep] = useState<OnboardingStepId | null>(null);
  const [orgName, setOrgName] = useState("");
  const [orgIndustry, setOrgIndustry] = useState("");
  const [orgSize, setOrgSize] = useState("2-10");
  const [workspaceName, setWorkspaceName] = useState("");
  const [selectedOrgId, setSelectedOrgId] = useState("");

  const [providerSlug, setProviderSlug] = useState("openai");
  const [providerLabel, setProviderLabel] = useState("Primary Key");
  const [providerKey, setProviderKey] = useState("");
  const [providerBaseUrl, setProviderBaseUrl] = useState("");
  const [targetWorkspaceId, setTargetWorkspaceId] = useState("");

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MEMBER");
  const [inviteOrgId, setInviteOrgId] = useState("");

  const statusQuery = useQuery({
    queryKey: ["onboarding", "status"],
    queryFn: () => apiFetch<OnboardingStatusResponse>("/api/v1/onboarding/status"),
  });

  const plansQuery = useQuery({
    queryKey: ["onboarding", "plans"],
    queryFn: () => apiFetch<{ plans: ReadonlyArray<PlanItem> }>("/api/v1/onboarding/plans"),
  });

  const invalidateOnboarding = () => {
    void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
  };

  const startMutation = useMutation({
    mutationFn: (journeyType: JourneyType) =>
      apiFetch<OnboardingStatusResponse>("/api/v1/onboarding/start", {
        method: "POST",
        body: JSON.stringify({ journeyType }),
      }),
    onSuccess: (data) => {
      invalidateOnboarding();
      toast({ title: `Onboarding journey set to ${data.progress.journeyType}.`, variant: "success" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Failed to start onboarding.",
        variant: "error",
      });
    },
  });

  const completeStepMutation = useMutation({
    mutationFn: (stepId: OnboardingStepId) =>
      apiFetch<OnboardingStatusResponse>(`/api/v1/onboarding/steps/${stepId}/complete`, {
        method: "POST",
      }),
    onSuccess: (data) => {
      invalidateOnboarding();
      setActiveStep(data.progress.currentStep);
      toast({ title: "Step verified and completed.", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Step validation failed.",
        variant: "error",
      });
    },
  });

  const skipStepMutation = useMutation({
    mutationFn: (stepId: OnboardingStepId) =>
      apiFetch<OnboardingStatusResponse>(`/api/v1/onboarding/steps/${stepId}/skip`, {
        method: "POST",
      }),
    onSuccess: (data) => {
      invalidateOnboarding();
      setActiveStep(data.progress.currentStep);
      toast({ title: "Optional step skipped.", variant: "info" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Cannot skip this step.",
        variant: "error",
      });
    },
  });

  const requestVerifyEmailMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ message?: string }>("/api/v1/auth/email/verification/request", {
        method: "POST",
      }),
    onSuccess: () => {
      invalidateOnboarding();
      toast({
        title: "Verification email dispatched. Check your inbox or Security Settings.",
        variant: "success",
      });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Could not request verification email.",
        variant: "error",
      });
    },
  });

  const createOrgMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ organization: { id: string; name: string } }>("/api/v1/onboarding/organization", {
        method: "POST",
        body: JSON.stringify({
          name: orgName.trim(),
          ...(orgIndustry.trim() ? { industry: orgIndustry.trim() } : {}),
          ...(orgSize ? { companySize: orgSize } : {}),
        }),
      }),
    onSuccess: (res) => {
      setOrgName("");
      setSelectedOrgId(res.organization.id);
      setInviteOrgId(res.organization.id);
      invalidateOnboarding();
      toast({ title: `Organization "${res.organization.name}" created.`, variant: "success" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Failed to create organization.",
        variant: "error",
      });
    },
  });

  const createWorkspaceMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ workspace: { id: string; name: string } }>("/api/v1/onboarding/workspace", {
        method: "POST",
        body: JSON.stringify({
          name: workspaceName.trim(),
          ...(selectedOrgId ? { organizationId: selectedOrgId } : {}),
        }),
      }),
    onSuccess: (res) => {
      setWorkspaceName("");
      setTargetWorkspaceId(res.workspace.id);
      invalidateOnboarding();
      toast({ title: `Workspace "${res.workspace.name}" created.`, variant: "success" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Failed to create workspace.",
        variant: "error",
      });
    },
  });

  const saveProviderMutation = useMutation({
    mutationFn: () => {
      const wsId = targetWorkspaceId || statusQuery.data?.workspaces[0]?.id;
      if (!wsId) {
        throw new Error("Please create or select a workspace first.");
      }
      return apiFetch<{ credential: { id: string } }>(`/api/v1/workspaces/${wsId}/providers`, {
        method: "POST",
        body: JSON.stringify({
          providerSlug,
          label: providerLabel.trim() || "Primary Key",
          apiKey: providerKey.trim(),
          ...(providerBaseUrl.trim() ? { baseUrl: providerBaseUrl.trim() } : {}),
        }),
      });
    },
    onSuccess: () => {
      setProviderKey("");
      invalidateOnboarding();
      toast({ title: "Provider credential encrypted and saved in vault.", variant: "success" });
    },
    onError: (err) => {
      toast({
        title:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Failed to save provider.",
        variant: "error",
      });
    },
  });

  const testProviderMutation = useMutation({
    mutationFn: ({ workspaceId, credentialId }: { workspaceId: string; credentialId: string }) =>
      apiFetch<{ ok: boolean; providerSlug: string; modelCount?: number; error?: string }>(
        `/api/v1/onboarding/workspaces/${workspaceId}/providers/${credentialId}/test`,
        { method: "POST" },
      ),
    onSuccess: (res) => {
      invalidateOnboarding();
      toast({
        title: `Connection verified for ${res.providerSlug} (${res.modelCount ?? 0} models detected).`,
        variant: "success",
      });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Provider connection test failed.",
        variant: "error",
      });
    },
  });

  const verifyFirstInteractionMutation = useMutation({
    mutationFn: () =>
      apiFetch<OnboardingStatusResponse>("/api/v1/onboarding/first-interaction/complete", {
        method: "POST",
      }),
    onSuccess: () => {
      invalidateOnboarding();
      toast({ title: "First AI interaction milestone verified.", variant: "success" });
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "No completed generation found yet.",
        variant: "error",
      });
    },
  });

  const sendInviteMutation = useMutation({
    mutationFn: () => {
      const orgId = inviteOrgId || statusQuery.data?.organizations[0]?.id;
      if (!orgId) {
        throw new Error("Create or select an organization first.");
      }
      return apiFetch(`/api/v1/organizations/${orgId}/invitations`, {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail.trim(), roleKey: inviteRole }),
      });
    },
    onSuccess: () => {
      setInviteEmail("");
      toast({ title: "Invitation created and queued.", variant: "success" });
    },
    onError: (err) => {
      toast({
        title:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Failed to invite member.",
        variant: "error",
      });
    },
  });

  const finishOnboardingMutation = useMutation({
    mutationFn: () =>
      apiFetch<OnboardingStatusResponse>("/api/v1/onboarding/complete", {
        method: "POST",
      }),
    onSuccess: () => {
      invalidateOnboarding();
      toast({ title: "Onboarding completed. Welcome to NEXVISION AI!", variant: "success" });
      void navigate("/");
    },
    onError: (err) => {
      toast({
        title: err instanceof ApiError ? err.message : "Complete mandatory steps first.",
        variant: "error",
      });
    },
  });

  const state = statusQuery.data;
  const steps = state?.steps ?? [];
  const currentStepId = activeStep ?? state?.progress.currentStep ?? "account_security";
  const currentStep = steps.find((s) => s.id === currentStepId) ?? steps[0];
  const completedCount = steps.filter((s) => s.completed || s.skipped).length;
  const progressPct = steps.length > 0 ? Math.round((completedCount / steps.length) * 100) : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-accent" />
            <h1 className="text-xl font-semibold text-foreground">
              Enterprise Onboarding &amp; Activation
            </h1>
            {state && <Badge variant="accent">{state.progress.status}</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">
            Configure security, workspace tenancy, AI provider credentials, and your first verified
            generation for {user?.displayName ?? user?.email}.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {(["INDIVIDUAL", "TEAM", "ENTERPRISE"] as const).map((journey) => (
            <Button
              key={journey}
              size="sm"
              variant={state?.progress.journeyType === journey ? "default" : "secondary"}
              onClick={() => startMutation.mutate(journey)}
              disabled={startMutation.isPending && startMutation.variables === journey}
            >
              {journey}
            </Button>
          ))}
        </div>
      </div>

      {/* Progress Bar */}
      <Card className="p-4">
        <div className="flex items-center justify-between text-xs font-medium text-muted">
          <span>
            Activation Progress ({completedCount} of {steps.length} steps)
          </span>
          <span>{progressPct}%</span>
        </div>
        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
          <div
            className="h-full rounded-full bg-accent transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Checklist */}
        <Card className="p-4 lg:col-span-4">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted">
            Setup Checklist
          </h2>
          <ul className="space-y-1.5">
            {steps.map((step) => {
              const isSelected = step.id === currentStepId;
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    onClick={() => setActiveStep(step.id)}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-accent/10 font-medium text-foreground ring-1 ring-accent/30"
                        : "hover:bg-surface-muted text-muted hover:text-foreground"
                    }`}
                  >
                    {step.completed ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                    ) : step.skipped ? (
                      <SkipForward className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    ) : (
                      <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate">{step.title}</span>
                        {step.optional && (
                          <span className="text-[10px] text-muted">Optional</span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>

        {/* Right Active Step Panel */}
        <Card className="space-y-5 p-6 lg:col-span-8">
          {statusQuery.isLoading ? (
            <p className="text-sm text-muted">Loading onboarding state...</p>
          ) : currentStep ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <h2 className="text-lg font-semibold text-foreground">{currentStep.title}</h2>
                  <p className="mt-1 text-sm text-muted">{currentStep.description}</p>
                </div>
                <div className="flex items-center gap-2">
                  {currentStep.optional && !currentStep.completed && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => skipStepMutation.mutate(currentStep.id)}
                      disabled={skipStepMutation.isPending}
                    >
                      Skip
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => completeStepMutation.mutate(currentStep.id)}
                    disabled={completeStepMutation.isPending}
                  >
                    Verify &amp; Continue
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {/* Step 1: Account & Security */}
              {currentStep.id === "account_security" && state && (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border border-border p-4">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <MailCheck className="h-4 w-4 text-accent" />
                          Email Verification
                        </span>
                        <Badge variant={state.domainSignals.emailVerified ? "success" : "warning"}>
                          {state.domainSignals.emailVerified ? "Verified" : "Required"}
                        </Badge>
                      </div>
                      <p className="mt-2 text-xs text-muted">
                        Server-verified email confirmation protects account recovery and workspace
                        invitations.
                      </p>
                      {!state.domainSignals.emailVerified && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="mt-3"
                          onClick={() => requestVerifyEmailMutation.mutate()}
                          disabled={requestVerifyEmailMutation.isPending}
                        >
                          Request Verification Email
                        </Button>
                      )}
                    </div>

                    <div className="rounded-lg border border-border p-4">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <ShieldCheck className="h-4 w-4 text-accent" />
                          Two-Factor Auth (TOTP)
                        </span>
                        <Badge variant={state.domainSignals.mfaEnabled ? "success" : "default"}>
                          {state.domainSignals.mfaEnabled
                            ? "Enabled"
                            : state.domainSignals.organizationMfaRequired
                              ? "Org Required"
                              : "Recommended"}
                        </Badge>
                      </div>
                      <p className="mt-2 text-xs text-muted">
                        Protect API keys and billing settings with TOTP multi-factor authentication.
                      </p>
                      <Link
                        to="/settings"
                        className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                      >
                        Manage MFA in Security Settings
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 2: Organization Setup */}
              {currentStep.id === "organization_setup" && state && (
                <div className="space-y-4">
                  {state.organizations.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-medium text-muted">Your Organizations</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {state.organizations.map((org) => (
                          <div
                            key={org.id}
                            className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs"
                          >
                            <span className="flex items-center gap-2 font-medium">
                              <Building2 className="h-3.5 w-3.5 text-accent" />
                              {org.name}
                            </span>
                            <Badge>{org.roleKey}</Badge>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-muted">
                        Organization Name
                      </label>
                      <input
                        value={orgName}
                        onChange={(e) => setOrgName(e.target.value)}
                        placeholder="Acme AI Labs"
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted">Industry</label>
                      <input
                        value={orgIndustry}
                        onChange={(e) => setOrgIndustry(e.target.value)}
                        placeholder="Software / Research"
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted">Company Size</label>
                      <select
                        value={orgSize}
                        onChange={(e) => setOrgSize(e.target.value)}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      >
                        <option value="1">Solo (1)</option>
                        <option value="2-10">2–10</option>
                        <option value="11-50">11–50</option>
                        <option value="51-250">51–250</option>
                        <option value="250+">250+</option>
                      </select>
                    </div>
                    <div className="flex items-end">
                      <Button
                        onClick={() => createOrgMutation.mutate()}
                        disabled={orgName.trim().length < 2 || createOrgMutation.isPending}
                      >
                        Create Organization
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 3: Workspace Setup */}
              {currentStep.id === "workspace_setup" && state && (
                <div className="space-y-4">
                  <div className="grid gap-2 sm:grid-cols-2">
                    {state.workspaces.map((ws) => (
                      <div
                        key={ws.id}
                        className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs"
                      >
                        <div>
                          <p className="font-medium text-foreground">{ws.name}</p>
                          <p className="text-[11px] text-muted">{ws.type}</p>
                        </div>
                        <Badge variant="success">{ws.status}</Badge>
                      </div>
                    ))}
                  </div>

                  <div className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-medium text-muted">Workspace Name</label>
                      <input
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                        placeholder="Engineering Workspace"
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted">
                        Organization (Optional)
                      </label>
                      <select
                        value={selectedOrgId}
                        onChange={(e) => setSelectedOrgId(e.target.value)}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      >
                        <option value="">Personal Workspace</option>
                        {state.organizations.map((org) => (
                          <option key={org.id} value={org.id}>
                            {org.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-end">
                      <Button
                        onClick={() => createWorkspaceMutation.mutate()}
                        disabled={
                          workspaceName.trim().length < 2 || createWorkspaceMutation.isPending
                        }
                      >
                        Create Workspace
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 4: Plan Review */}
              {currentStep.id === "plan_review" && (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    {(plansQuery.data?.plans ?? []).slice(0, 6).map((plan) => (
                      <div key={plan.id} className="rounded-lg border border-border p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-foreground">{plan.name}</span>
                          <Badge>{plan.tier}</Badge>
                        </div>
                        <p className="mt-1.5 line-clamp-2 text-muted">{plan.description}</p>
                        {plan.trialDays > 0 && (
                          <p className="mt-2 text-[11px] font-medium text-accent">
                            {plan.trialDays}-day trial available
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                  <Link
                    to="/billing"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline"
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    Open Billing &amp; Subscription Management
                  </Link>
                </div>
              )}

              {/* Step 5: Provider Setup */}
              {currentStep.id === "provider_setup" && state && (
                <div className="space-y-4">
                  {state.configuredProviders.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-medium text-muted">Configured Vault Credentials</p>
                      <div className="space-y-2">
                        {state.configuredProviders.map((cred) => (
                          <div
                            key={cred.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2">
                              <KeyRound className="h-3.5 w-3.5 text-accent" />
                              <span className="font-medium">{cred.provider.displayName}</span>
                              <span className="text-muted">({cred.label})</span>
                              <code className="rounded bg-surface-muted px-1.5 py-0.5 text-[11px]">
                                {cred.keyMask}
                              </code>
                            </div>
                            <div className="flex items-center gap-2">
                              {cred.lastVerifiedAt && <Badge variant="success">Verified</Badge>}
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  testProviderMutation.mutate({
                                    workspaceId: cred.workspaceId,
                                    credentialId: cred.id,
                                  })
                                }
                                disabled={testProviderMutation.isPending}
                              >
                                Test Connection
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-muted">Workspace</label>
                      <select
                        value={targetWorkspaceId || state.workspaces[0]?.id || ""}
                        onChange={(e) => setTargetWorkspaceId(e.target.value)}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      >
                        {state.workspaces.map((ws) => (
                          <option key={ws.id} value={ws.id}>
                            {ws.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted">Provider</label>
                      <select
                        value={providerSlug}
                        onChange={(e) => setProviderSlug(e.target.value)}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      >
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="gemini">Google Gemini</option>
                        <option value="openrouter">OpenRouter</option>
                        <option value="ollama">Ollama (Local)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted">Label</label>
                      <input
                        value={providerLabel}
                        onChange={(e) => setProviderLabel(e.target.value)}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted">
                        API Key (Encrypted AES-256-GCM)
                      </label>
                      <input
                        type="password"
                        value={providerKey}
                        onChange={(e) => setProviderKey(e.target.value)}
                        placeholder={providerSlug === "ollama" ? "ollama-local" : "sk-..."}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                      />
                    </div>
                    {providerSlug === "ollama" && (
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-muted">
                          Base URL (SSRF-validated)
                        </label>
                        <input
                          value={providerBaseUrl}
                          onChange={(e) => setProviderBaseUrl(e.target.value)}
                          placeholder="http://localhost:11434"
                          className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                        />
                      </div>
                    )}
                    <div className="sm:col-span-2">
                      <Button
                        onClick={() => saveProviderMutation.mutate()}
                        disabled={!providerKey.trim() || saveProviderMutation.isPending}
                      >
                        Save Encrypted Provider Key
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 6: First AI Interaction */}
              {currentStep.id === "first_interaction" && state && (
                <div className="space-y-4">
                  <div className="rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-sm font-medium">
                        <MessageSquare className="h-4 w-4 text-accent" />
                        First Completed Generation
                      </span>
                      <Badge
                        variant={
                          state.domainSignals.firstCompletedGenerationId ? "success" : "warning"
                        }
                      >
                        {state.domainSignals.firstCompletedGenerationId
                          ? "Verified"
                          : "Awaiting Generation"}
                      </Badge>
                    </div>
                    <p className="mt-2 text-xs text-muted">
                      Launch a conversation and complete one real AI generation. Onboarding checks
                      PostgreSQL generation records before marking activation complete.
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button variant="secondary" size="sm" onClick={() => void navigate("/")}>
                        Open AI Chat Workspace
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => verifyFirstInteractionMutation.mutate()}
                        disabled={verifyFirstInteractionMutation.isPending}
                      >
                        Verify First Interaction
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 7: Team Invitations */}
              {currentStep.id === "team_invitations" && state && (
                <div className="space-y-4">
                  {state.organizations.length === 0 ? (
                    <p className="text-xs text-muted">
                      No organization created yet. You can skip this step or create an organization
                      first.
                    </p>
                  ) : (
                    <div className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-medium text-muted">Organization</label>
                        <select
                          value={inviteOrgId || state.organizations[0]?.id || ""}
                          onChange={(e) => setInviteOrgId(e.target.value)}
                          className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                        >
                          {state.organizations.map((org) => (
                            <option key={org.id} value={org.id}>
                              {org.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-muted">
                          Teammate Email
                        </label>
                        <input
                          type="email"
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                          placeholder="teammate@company.com"
                          className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-muted">Role</label>
                        <select
                          value={inviteRole}
                          onChange={(e) => setInviteRole(e.target.value)}
                          className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
                        >
                          <option value="MEMBER">MEMBER</option>
                          <option value="ADMIN">ADMIN</option>
                          <option value="BILLING_ADMIN">BILLING_ADMIN</option>
                        </select>
                      </div>
                      <div className="sm:col-span-3">
                        <Button
                          onClick={() => sendInviteMutation.mutate()}
                          disabled={!inviteEmail.includes("@") || sendInviteMutation.isPending}
                        >
                          <Users className="mr-1.5 h-3.5 w-3.5" />
                          Send Organization Invitation
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Step 8: Feature Tour & Finish */}
              {currentStep.id === "feature_tour" && (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      {
                        to: "/projects",
                        icon: FolderKanban,
                        title: "Projects & Knowledge",
                        desc: "Upload PDF/DOCX documents for hybrid pgvector + full-text retrieval.",
                      },
                      {
                        to: "/models",
                        icon: Cpu,
                        title: "Model Hub & Intelligent Routing",
                        desc: "Compare latency, context windows, and cost-aware routing policies.",
                      },
                      {
                        to: "/agents",
                        icon: Bot,
                        title: "Bounded Agents & MCP",
                        desc: "Run tool-augmented agents with human-in-the-loop approvals.",
                      },
                      {
                        to: "/workflows",
                        icon: Workflow,
                        title: "Workflow Automation",
                        desc: "Schedule recurring multi-agent pipelines with budget enforcement.",
                      },
                      {
                        to: "/artifacts",
                        icon: Layers,
                        title: "Sandboxed Artifacts",
                        desc: "Preview interactive HTML/React/Markdown outputs in an isolated origin.",
                      },
                    ].map((item) => (
                      <Link
                        key={item.to}
                        to={item.to}
                        className="flex items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:bg-surface-muted"
                      >
                        <item.icon className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                        <div>
                          <p className="text-xs font-semibold text-foreground">{item.title}</p>
                          <p className="mt-0.5 text-[11px] text-muted">{item.desc}</p>
                        </div>
                      </Link>
                    ))}
                  </div>

                  <div className="flex justify-end pt-2">
                    <Button
                      onClick={() => finishOnboardingMutation.mutate()}
                      disabled={finishOnboardingMutation.isPending}
                    >
                      <Rocket className="mr-1.5 h-4 w-4" />
                      Finish Onboarding
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
