import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { CheckCircle2, MailCheck } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

interface InvitationInfo {
  readonly id: string;
  readonly email: string;
  readonly roleKey: string;
  readonly status: string;
  readonly expiresAt: string;
  readonly organization: { readonly id: string; readonly name: string; readonly status: string };
}

export function InvitationAcceptPage() {
  const { token } = useParams<{ token: string }>();
  const { reloadSession } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const invQuery = useQuery({
    queryKey: ["invitation-preview", token],
    enabled: Boolean(token),
    queryFn: () => apiFetch<{ invitation: InvitationInfo }>(`/api/v1/invitations/${token}`),
  });

  const acceptMutation = useMutation({
    mutationFn: () => apiFetch(`/api/v1/invitations/${token}/accept`, { method: "POST" }),
    onSuccess: async () => {
      await reloadSession();
      toast({ title: "Organization invitation accepted.", variant: "success" });
      navigate("/organization", { replace: true });
    },
    onError: (err: Error) =>
      toast({ title: err instanceof ApiError ? err.message : err.message, variant: "error" }),
  });

  const inv = invQuery.data?.invitation;

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-md space-y-4 p-6">
        <div className="flex items-center gap-2">
          <MailCheck className="h-5 w-5 text-accent" />
          <h1 className="font-serif text-xl font-semibold text-foreground">
            Organization Invitation
          </h1>
        </div>
        {invQuery.isLoading && <p className="text-sm text-muted">Validating invitation...</p>}
        {invQuery.isError && (
          <p className="text-sm text-red-500">
            Invitation is invalid, expired, or you are not authorized.
          </p>
        )}
        {inv && (
          <div className="space-y-3 text-xs">
            <p className="text-foreground">
              You have been invited to join{" "}
              <span className="font-semibold">{inv.organization.name}</span> as{" "}
              <Badge variant="accent">{inv.roleKey}</Badge>.
            </p>
            <p className="text-muted">Invited email: {inv.email}</p>
            <p className="text-muted">
              Status: <Badge>{inv.status}</Badge> · Expires{" "}
              {new Date(inv.expiresAt).toLocaleString()}
            </p>
            <Button
              className="w-full"
              disabled={inv.status !== "PENDING" || acceptMutation.isPending}
              onClick={() => acceptMutation.mutate()}
            >
              <CheckCircle2 className="h-4 w-4" />
              {acceptMutation.isPending ? "Accepting..." : "Accept Invitation"}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
