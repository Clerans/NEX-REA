import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Sparkles, Lock, Mail } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ApiError } from "@/lib/api";
import { useToast } from "@/lib/toast";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Password is required."),
});

type LoginValues = z.infer<typeof loginSchema>;

export function LoginPage() {
  const { user, login, verifyMfaChallenge } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [serverError, setServerError] = useState<string | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<{
    challengeToken: string;
    mfaEnrollmentRequired: boolean;
  } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);

  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  if (user) {
    return <Navigate to="/" replace />;
  }

  const from = (location.state as { from?: string } | null)?.from ?? "/";

  const onSubmit = async (values: LoginValues) => {
    setServerError(null);
    try {
      const res = await login(values);
      if (res.mfaRequired && res.challengeToken) {
        setMfaChallenge({
          challengeToken: res.challengeToken,
          mfaEnrollmentRequired: Boolean(res.mfaEnrollmentRequired),
        });
        return;
      }
      toast({ title: "Welcome back", variant: "success" });
      navigate(from, { replace: true });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Unable to sign in.";
      setServerError(msg);
    }
  };

  const onVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallenge) return;
    setServerError(null);
    try {
      await verifyMfaChallenge({
        challengeToken: mfaChallenge.challengeToken,
        ...(useRecovery ? { recoveryCode: mfaCode.trim() } : { code: mfaCode.trim() }),
      });
      toast({ title: "MFA verified", variant: "success" });
      navigate(from, { replace: true });
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : "Invalid verification code.");
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-accent/12 text-accent">
            <Sparkles className="h-5 w-5" />
          </div>
          <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
            Sign in to NEXVISION AI
          </h1>
          <p className="mt-1 text-sm text-muted">
            Multi-provider AI workspace with isolated session cookies &amp; vault encryption
          </p>
        </div>

        <Card>
          {mfaChallenge ? (
            <form onSubmit={onVerifyMfa} className="space-y-4">
              {serverError && (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {serverError}
                </div>
              )}
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-foreground">
                  {mfaChallenge.mfaEnrollmentRequired
                    ? "Organization MFA Required"
                    : "Two-Factor Authentication"}
                </h2>
                <p className="text-xs text-muted">
                  {useRecovery
                    ? "Enter a single-use recovery code."
                    : "Enter the 6-digit code from your authenticator app."}
                </p>
              </div>
              <Input
                type="text"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder={useRecovery ? "XXXX-XXXX-XXXX" : "123456"}
                autoComplete="one-time-code"
              />
              <Button type="submit" className="w-full" disabled={!mfaCode.trim()}>
                Verify &amp; Sign in
              </Button>
              <button
                type="button"
                onClick={() => {
                  setUseRecovery((v) => !v);
                  setMfaCode("");
                }}
                className="w-full text-center text-xs text-accent hover:underline"
              >
                {useRecovery ? "Use authenticator TOTP code instead" : "Use a single-use recovery code"}
              </button>
            </form>
          ) : (
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
            {serverError && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {serverError}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="login-email" className="text-xs font-medium text-foreground">
                Email address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted" />
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  placeholder="engineer@nexvision.ai"
                  className="pl-9"
                  {...form.register("email")}
                />
              </div>
              {form.formState.errors.email && (
                <p className="text-xs text-destructive">{form.formState.errors.email.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="login-password" className="text-xs font-medium text-foreground">
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted" />
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="••••••••••••"
                  className="pl-9"
                  {...form.register("password")}
                />
              </div>
              {form.formState.errors.password && (
                <p className="text-xs text-destructive">{form.formState.errors.password.message}</p>
              )}
            </div>

            <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Signing in..." : "Sign in"}
            </Button>
          </form>
          )}

          <div className="mt-4 border-t border-border pt-4 text-center text-xs text-muted">
            New to NEXVISION AI?{" "}
            <Link to="/register" className="font-medium text-accent hover:underline">
              Create an account
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
