import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Receipt,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

interface PlanItem {
  readonly id: string;
  readonly slug: string;
  readonly tier: string;
  readonly name: string;
  readonly description: string;
  readonly trialDays: number;
  readonly isCustomEnterprise: boolean;
  readonly prices: ReadonlyArray<{
    readonly id: string;
    readonly interval: "MONTHLY" | "ANNUAL" | "CUSTOM";
    readonly currency: string;
    readonly unitAmountMinor: string | null;
  }>;
  readonly features: ReadonlyArray<{
    readonly featureKey: string;
    readonly valueType: string;
    readonly boolValue: boolean | null;
    readonly limitValue: string | null;
    readonly textValue: string | null;
  }>;
}

interface BillingSummaryResponse {
  readonly subscription: {
    readonly id: string;
    readonly status: string;
    readonly interval: string;
    readonly currency: string;
    readonly currentPeriodEnd: string;
    readonly trialEndsAt: string | null;
    readonly gracePeriodEndsAt: string | null;
    readonly cancelAtPeriodEnd: boolean;
    readonly plan: { readonly id: string; readonly name: string; readonly tier: string };
  } | null;
  readonly entitlements: ReadonlyArray<{
    readonly featureKey: string;
    readonly allowed: boolean;
    readonly limit: string | null;
    readonly source: string;
  }>;
}

interface InvoiceRecord {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly status: string;
  readonly currency: string;
  readonly totalMinor: string;
  readonly amountPaidMinor: string;
  readonly amountDueMinor: string;
  readonly issuedAt: string;
}

interface PaymentRecord {
  readonly id: string;
  readonly provider: string;
  readonly externalPaymentId: string | null;
  readonly status: string;
  readonly currency: string;
  readonly amountMinor: string;
  readonly refundedMinor: string;
  readonly createdAt: string;
}

const formatCents = (minorStr: string | null, currency = "USD"): string => {
  if (minorStr === null) return "Custom";
  const cents = BigInt(minorStr);
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return `${currency} ${whole.toString()}.${frac}`;
};

export function BillingPage() {
  const { activeWorkspace } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [selectedOrgId, setSelectedOrgId] = useState("");
  const [interval, setInterval] = useState<"MONTHLY" | "ANNUAL">("MONTHLY");
  const [confirmCancel, setConfirmCancel] = useState(false);

  const orgsQuery = useQuery({
    queryKey: ["organizations"],
    queryFn: () =>
      apiFetch<{ organizations: Array<{ id: string; name: string; roleKey: string }> }>(
        "/api/v1/organizations",
      ),
  });

  const orgs = orgsQuery.data?.organizations ?? [];
  const activeOrgId = selectedOrgId || activeWorkspace?.organizationId || orgs[0]?.id || "";
  const activeOrg = orgs.find((o) => o.id === activeOrgId) ?? null;

  const plansQuery = useQuery({
    queryKey: ["billing-plans"],
    queryFn: () => apiFetch<{ plans: PlanItem[] }>("/api/v1/billing/plans"),
  });

  const subQuery = useQuery({
    queryKey: ["billing-subscription", activeOrgId],
    enabled: Boolean(activeOrgId),
    queryFn: () =>
      apiFetch<BillingSummaryResponse>(`/api/v1/organizations/${activeOrgId}/billing/subscription`),
  });

  const invoicesQuery = useQuery({
    queryKey: ["billing-invoices", activeOrgId],
    enabled: Boolean(activeOrgId),
    queryFn: () =>
      apiFetch<{ invoices: InvoiceRecord[] }>(`/api/v1/organizations/${activeOrgId}/billing/invoices`),
  });

  const paymentsQuery = useQuery({
    queryKey: ["billing-payments", activeOrgId],
    enabled: Boolean(activeOrgId),
    queryFn: () =>
      apiFetch<{ payments: PaymentRecord[] }>(`/api/v1/organizations/${activeOrgId}/billing/payments`),
  });

  const checkoutMutation = useMutation({
    mutationFn: ({ planId, startTrial }: { planId: string; startTrial?: boolean }) =>
      apiFetch<{ subscription: { status: string }; checkout?: { checkoutUrl: string } | null }>(
        `/api/v1/organizations/${activeOrgId}/billing/checkout`,
        {
          method: "POST",
          body: { planId, interval, ...(startTrial ? { startTrial } : {}) },
        },
      ),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["billing-subscription", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["billing-invoices", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["billing-payments", activeOrgId] });
      toast({
        title: data.checkout
          ? "Checkout & invoice created (awaiting verified payment confirmation)."
          : `Subscription updated (${data.subscription.status}).`,
        variant: "success",
      });
    },
    onError: (err: Error) =>
      toast({ title: err instanceof ApiError ? err.message : err.message, variant: "error" }),
  });

  const cancelMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/billing/cancel`, {
        method: "POST",
        body: { immediate: false },
      }),
    onSuccess: () => {
      setConfirmCancel(false);
      qc.invalidateQueries({ queryKey: ["billing-subscription", activeOrgId] });
      toast({ title: "Subscription scheduled for end-of-period cancellation.", variant: "info" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const reactivateMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/organizations/${activeOrgId}/billing/reactivate`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-subscription", activeOrgId] });
      toast({ title: "Subscription reactivated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const reconcileMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ report: { checkedCount: number; matchedCount: number; discrepancies: unknown[] } }>(
        `/api/v1/organizations/${activeOrgId}/billing/reconcile`,
        { method: "POST" },
      ),
    onSuccess: (data) => {
      toast({
        title: `Reconciled ${data.report.checkedCount} payment(s); ${data.report.discrepancies.length} discrepancy(ies).`,
        variant: data.report.discrepancies.length > 0 ? "error" : "success",
      });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const canManage = activeOrg?.roleKey === "OWNER" || activeOrg?.roleKey === "BILLING_ADMIN";
  const sub = subQuery.data?.subscription ?? null;
  const entitlements = subQuery.data?.entitlements ?? [];
  const plans = plansQuery.data?.plans ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div>
            <h1 className="font-serif text-2xl font-semibold text-foreground">
              Subscriptions &amp; Billing
            </h1>
            <p className="text-sm text-muted">
              Server-verified SaaS plans, entitlements, invoices, and payment ledger. Configurable placeholder pricing shown until payment gateway cutover.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {orgs.length > 0 && (
              <select
                value={activeOrgId}
                onChange={(e) => setSelectedOrgId(e.target.value)}
                className="h-9 rounded-lg border border-border bg-surface px-3 text-xs"
              >
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.roleKey})
                  </option>
                ))}
              </select>
            )}
            <div className="flex rounded-lg border border-border bg-surface p-0.5 text-xs">
              {(["MONTHLY", "ANNUAL"] as const).map((intOpt) => (
                <button
                  key={intOpt}
                  type="button"
                  onClick={() => setInterval(intOpt)}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    interval === intOpt ? "bg-accent text-accent-foreground" : "text-muted"
                  }`}
                >
                  {intOpt === "MONTHLY" ? "Monthly" : "Annual"}
                </button>
              ))}
            </div>
          </div>
        </header>

        {!activeOrg ? (
          <Card className="p-6 text-center text-sm text-muted">
            Create or join an organization to manage organization subscriptions and invoices.
          </Card>
        ) : subQuery.isError ? (
          <Card className="flex items-center gap-3 border-amber-500/30 p-5 text-sm text-amber-600">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <span>
              You lack billing permission (`billing:read`) for {activeOrg.name}. Only `OWNER` or `BILLING_ADMIN` may view organization billing.
            </span>
          </Card>
        ) : (
          <>
            {/* Current Subscription */}
            <Card className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <CreditCard className="h-5 w-5 text-accent" />
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-semibold">
                        {sub ? `${sub.plan.name} Plan` : "Free Default (No Active Paid Subscription)"}
                      </span>
                      <Badge variant={sub?.status === "ACTIVE" || sub?.status === "TRIALING" ? "accent" : "default"}>
                        {sub?.status ?? "FREE"}
                      </Badge>
                    </div>
                    {sub && (
                      <p className="text-xs text-muted">
                        Interval: {sub.interval} · Current period ends{" "}
                        {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                </div>
                {canManage && sub && (
                  <div className="flex items-center gap-2">
                    {sub.status === "CANCEL_AT_PERIOD_END" ? (
                      <Button size="sm" onClick={() => reactivateMutation.mutate()}>
                        Reactivate Subscription
                      </Button>
                    ) : (
                      ["ACTIVE", "TRIALING", "PAST_DUE"].includes(sub.status) &&
                      (confirmCancel ? (
                        <div className="flex items-center gap-1.5">
                          <Button size="sm" variant="destructive" onClick={() => cancelMutation.mutate()}>
                            Confirm Cancel at Period End
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>
                            Keep
                          </Button>
                        </div>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => setConfirmCancel(true)}>
                          Cancel Subscription
                        </Button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {sub?.status === "PAST_DUE" && (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600">
                  Payment failed. Paid entitlements remain active only until grace period ends (
                  {sub.gracePeriodEndsAt ? new Date(sub.gracePeriodEndsAt).toLocaleString() : "N/A"}).
                </div>
              )}

              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Server-Resolved Entitlements
                </h3>
                <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {entitlements.slice(0, 12).map((ent) => (
                    <div
                      key={ent.featureKey}
                      className="flex items-center justify-between rounded-lg border border-border px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate font-mono text-[11px]">{ent.featureKey}</span>
                      <span className={ent.allowed ? "font-semibold text-emerald-600" : "text-muted"}>
                        {ent.limit !== null ? ent.limit : ent.allowed ? "Yes" : "No"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Card>

            {/* 6-Plan Catalog */}
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-foreground">Available SaaS Plans</h2>
              <div className="grid gap-4 md:grid-cols-3">
                {plans.map((p) => {
                  const matchedPrice =
                    p.prices.find((pr) => pr.interval === interval) ?? p.prices[0];
                  const isCurrent = sub?.plan.id === p.id;
                  return (
                    <Card
                      key={p.id}
                      className={`flex flex-col justify-between space-y-4 ${
                        isCurrent ? "border-accent ring-1 ring-accent/30" : ""
                      }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-foreground">{p.name}</span>
                          <Badge>{p.tier}</Badge>
                        </div>
                        <p className="text-lg font-semibold text-foreground">
                          {p.isCustomEnterprise
                            ? "Custom Contract"
                            : formatCents(matchedPrice?.unitAmountMinor ?? "0", matchedPrice?.currency)}
                          {!p.isCustomEnterprise && (
                            <span className="text-xs font-normal text-muted">
                              /{interval === "ANNUAL" ? "yr" : "mo"}
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-muted">{p.description}</p>
                      </div>

                      {canManage && !p.isCustomEnterprise && (
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant={isCurrent ? "outline" : "default"}
                            className="flex-1"
                            disabled={checkoutMutation.isPending}
                            onClick={() => checkoutMutation.mutate({ planId: p.id })}
                          >
                            {isCurrent ? "Current Tier" : matchedPrice?.unitAmountMinor === "0" ? "Select Free" : "Initiate Checkout"}
                          </Button>
                          {p.trialDays > 0 && !sub && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                checkoutMutation.mutate({ planId: p.id, startTrial: true })
                              }
                            >
                              {p.trialDays}d Trial
                            </Button>
                          )}
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            </section>

            {/* Invoices & Payments */}
            <div className="grid gap-6 lg:grid-cols-2">
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <Receipt className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">Invoice History</h2>
                </div>
                {(invoicesQuery.data?.invoices ?? []).length === 0 ? (
                  <p className="text-xs text-muted">No invoices issued yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-xs">
                    {(invoicesQuery.data?.invoices ?? []).map((inv) => (
                      <li key={inv.id} className="flex items-center justify-between py-2">
                        <div>
                          <p className="font-mono font-medium">{inv.invoiceNumber}</p>
                          <p className="text-[11px] text-muted">
                            {new Date(inv.issuedAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span>{formatCents(inv.totalMinor, inv.currency)}</span>
                          <Badge>{inv.status}</Badge>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet className="h-4 w-4 text-accent" />
                    <h2 className="text-sm font-semibold">Payment Ledger</h2>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => reconcileMutation.mutate()}
                    disabled={reconcileMutation.isPending}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reconcile
                  </Button>
                </div>
                {(paymentsQuery.data?.payments ?? []).length === 0 ? (
                  <p className="text-xs text-muted">No payment records yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-xs">
                    {(paymentsQuery.data?.payments ?? []).map((pay) => (
                      <li key={pay.id} className="flex items-center justify-between py-2">
                        <div>
                          <p className="font-medium">
                            {formatCents(pay.amountMinor, pay.currency)} ({pay.provider})
                          </p>
                          <p className="font-mono text-[10px] text-muted">
                            {pay.externalPaymentId ?? pay.id}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          {pay.status === "SUCCEEDED" && (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                          )}
                          <Badge>{pay.status}</Badge>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
