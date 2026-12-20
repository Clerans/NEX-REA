import { Router, type Response } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { AppConfig } from "../config/env.js";
import type { AuthService, AuthTokenBundle } from "../auth/authService.js";
import type { SecurityService } from "../auth/securityService.js";
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from "../middleware/authenticate.js";
import type { RequestHandler } from "express";

const registerSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(12, "Password must be at least 12 characters").max(256),
  displayName: z.string().trim().min(1).max(120),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(256),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

const setAuthCookies = (res: Response, bundle: AuthTokenBundle, config: AppConfig): void => {
  const isProd = config.nodeEnv === "production";
  res.cookie(ACCESS_COOKIE_NAME, bundle.accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    maxAge: config.accessTokenTtlSeconds * 1000,
    path: "/",
  });
  res.cookie(REFRESH_COOKIE_NAME, bundle.refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    maxAge: config.refreshTokenTtlSeconds * 1000,
    path: "/api/v1/auth",
  });
};

const clearAuthCookies = (res: Response, config: AppConfig): void => {
  const isProd = config.nodeEnv === "production";
  res.clearCookie(ACCESS_COOKIE_NAME, { httpOnly: true, sameSite: "lax", secure: isProd, path: "/" });
  res.clearCookie(REFRESH_COOKIE_NAME, { httpOnly: true, sameSite: "lax", secure: isProd, path: "/api/v1/auth" });
};

export const createAuthRouter = (params: {
  readonly authService: AuthService;
  readonly securityService?: SecurityService;
  readonly config: AppConfig;
  readonly authenticate: RequestHandler;
  readonly authRateLimiter: RequestHandler;
}): Router => {
  const { authService, securityService, config, authenticate, authRateLimiter } = params;
  const router = Router();

  const metaFromReq = (req: {
    readonly correlationId: string;
    readonly ip?: string | undefined;
    readonly headers: Record<string, string | string[] | undefined>;
  }) => ({
    correlationId: req.correlationId,
    ipAddress: req.ip || "unknown",
    userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
  });

  router.post("/register", authRateLimiter, async (req, res) => {
    const input = registerSchema.parse(req.body);
    const bundle = await authService.register(input, {
      correlationId: req.correlationId,
      ipAddress: req.ip || "unknown",
      userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
    });

    setAuthCookies(res, bundle, config);
    res.status(201).json({
      user: bundle.user,
      defaultWorkspaceId: bundle.defaultWorkspaceId,
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      expiresInSeconds: bundle.expiresInSeconds,
    });
  });

  router.post("/login", authRateLimiter, async (req, res) => {
    const input = loginSchema.parse(req.body);
    const result = await authService.login(input, metaFromReq(req));

    if ("mfaRequired" in result && result.mfaRequired) {
      res.status(200).json(result);
      return;
    }

    setAuthCookies(res, result, config);
    res.status(200).json({
      user: result.user,
      defaultWorkspaceId: result.defaultWorkspaceId,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresInSeconds: result.expiresInSeconds,
    });
  });

  router.post("/refresh", authRateLimiter, async (req, res) => {
    const body = refreshSchema.parse(req.body ?? {});
    const cookieRefresh = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE_NAME];
    const token =
      typeof cookieRefresh === "string" && cookieRefresh.trim()
        ? cookieRefresh.trim()
        : (body.refreshToken ?? "");

    try {
      const bundle = await authService.refresh(token, {
        correlationId: req.correlationId,
        ipAddress: req.ip || "unknown",
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
      });

      setAuthCookies(res, bundle, config);
      res.status(200).json({
        user: bundle.user,
        defaultWorkspaceId: bundle.defaultWorkspaceId,
        accessToken: bundle.accessToken,
        refreshToken: bundle.refreshToken,
        expiresInSeconds: bundle.expiresInSeconds,
      });
    } catch (err) {
      clearAuthCookies(res, config);
      throw err;
    }
  });

  router.post("/logout", authenticate, async (req, res) => {
    if (!req.principal) {
      throw appError("UNAUTHORIZED", "Authentication required.", 401);
    }
    await authService.logoutSession(req.principal.sessionId, req.principal.userId, {
      correlationId: req.correlationId,
      ipAddress: req.ip || "unknown",
      userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
    });
    clearAuthCookies(res, config);
    res.status(204).send();
  });

  router.post("/logout-all", authenticate, async (req, res) => {
    if (!req.principal) {
      throw appError("UNAUTHORIZED", "Authentication required.", 401);
    }
    const revokedCount = await authService.revokeAllSessions(req.principal.userId, {
      correlationId: req.correlationId,
      ipAddress: req.ip || "unknown",
      userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
    });
    clearAuthCookies(res, config);
    res.status(200).json({ revokedCount });
  });

  router.get("/me", authenticate, (req, res) => {
    res.status(200).json({ user: req.principal });
  });

  if (securityService) {
    router.post("/mfa/enroll", authenticate, async (req, res) => {
      const enrolled = await securityService.enrollMfa(req.principal!.userId, req.principal!.email);
      res.status(200).json(enrolled);
    });

    router.post("/mfa/confirm", authenticate, authRateLimiter, async (req, res) => {
      const { code } = z.object({ code: z.string().trim().min(6).max(12) }).parse(req.body);
      const out = await securityService.confirmMfaEnrollment(
        req.principal!.userId,
        code,
        metaFromReq(req),
        req.principal!.sessionId,
      );
      res.status(200).json(out);
    });

    router.post("/mfa/verify", authRateLimiter, async (req, res) => {
      const input = z
        .object({
          challengeToken: z.string().min(10).max(512),
          code: z.string().trim().min(6).max(12).optional(),
          recoveryCode: z.string().trim().min(6).max(32).optional(),
        })
        .parse(req.body);
      const bundle = await securityService.verifyMfaChallenge({
        challengeToken: input.challengeToken,
        ...(input.code ? { code: input.code } : {}),
        ...(input.recoveryCode ? { recoveryCode: input.recoveryCode } : {}),
        meta: metaFromReq(req),
      });
      setAuthCookies(res, bundle, config);
      res.status(200).json({
        user: bundle.user,
        defaultWorkspaceId: bundle.defaultWorkspaceId,
        accessToken: bundle.accessToken,
        refreshToken: bundle.refreshToken,
        expiresInSeconds: bundle.expiresInSeconds,
      });
    });

    router.post("/mfa/disable", authenticate, authRateLimiter, async (req, res) => {
      const input = z
        .object({
          currentPassword: z.string().min(1).max(256),
          totpCode: z.string().trim().min(6).max(12).optional(),
        })
        .parse(req.body);
      await securityService.disableMfa({
        userId: req.principal!.userId,
        sessionId: req.principal!.sessionId,
        currentPassword: input.currentPassword,
        ...(input.totpCode ? { totpCode: input.totpCode } : {}),
        meta: metaFromReq(req),
      });
      res.status(200).json({ disabled: true });
    });

    router.post("/mfa/recovery-codes/regenerate", authenticate, authRateLimiter, async (req, res) => {
      const input = z
        .object({
          currentPassword: z.string().min(1).max(256),
          totpCode: z.string().trim().min(6).max(12).optional(),
        })
        .parse(req.body);
      const recoveryCodes = await securityService.regenerateRecoveryCodes({
        userId: req.principal!.userId,
        sessionId: req.principal!.sessionId,
        currentPassword: input.currentPassword,
        ...(input.totpCode ? { totpCode: input.totpCode } : {}),
        meta: metaFromReq(req),
      });
      res.status(200).json({ recoveryCodes });
    });

    router.get("/sessions", authenticate, async (req, res) => {
      const sessions = await securityService.listSessions(
        req.principal!.userId,
        req.principal!.sessionId,
      );
      res.status(200).json({ sessions });
    });

    router.delete("/sessions/:sessionId", authenticate, async (req, res) => {
      const { sessionId } = z.object({ sessionId: z.string().uuid() }).parse(req.params);
      await securityService.revokeSession(req.principal!.userId, sessionId, metaFromReq(req));
      if (sessionId === req.principal!.sessionId) {
        clearAuthCookies(res, config);
      }
      res.status(204).send();
    });

    router.post("/sessions/revoke-others", authenticate, async (req, res) => {
      const revokedCount = await securityService.revokeOtherSessions(
        req.principal!.userId,
        req.principal!.sessionId,
        metaFromReq(req),
      );
      res.status(200).json({ revokedCount });
    });

    router.post("/sessions/revoke-all", authenticate, async (req, res) => {
      const revokedCount = await authService.revokeAllSessions(
        req.principal!.userId,
        metaFromReq(req),
      );
      clearAuthCookies(res, config);
      res.status(200).json({ revokedCount });
    });

    router.post("/email/verification/request", authenticate, authRateLimiter, async (req, res) => {
      const out = await securityService.requestEmailVerification(
        req.principal!.userId,
        metaFromReq(req),
      );
      res.status(200).json(out);
    });

    router.post("/email/verification/confirm", authenticate, authRateLimiter, async (req, res) => {
      const { token } = z.object({ token: z.string().min(10).max(512) }).parse(req.body);
      const out = await securityService.confirmEmailVerification(
        req.principal!.userId,
        token,
        metaFromReq(req),
      );
      res.status(200).json(out);
    });

    router.post("/password/reset/request", authRateLimiter, async (req, res) => {
      const { email } = z.object({ email: z.string().trim().email().max(320) }).parse(req.body);
      const out = await securityService.requestPasswordReset(email, metaFromReq(req));
      res.status(200).json(out);
    });

    router.post("/password/reset/confirm", authRateLimiter, async (req, res) => {
      const input = z
        .object({
          token: z.string().min(10).max(512),
          newPassword: z.string().min(12).max(256),
        })
        .parse(req.body);
      const out = await securityService.confirmPasswordReset({
        token: input.token,
        newPassword: input.newPassword,
        meta: metaFromReq(req),
      });
      clearAuthCookies(res, config);
      res.status(200).json(out);
    });

    router.post("/password/change", authenticate, authRateLimiter, async (req, res) => {
      const input = z
        .object({
          currentPassword: z.string().min(1).max(256),
          newPassword: z.string().min(12).max(256),
          totpCode: z.string().trim().min(6).max(12).optional(),
        })
        .parse(req.body);
      await securityService.changePassword({
        userId: req.principal!.userId,
        sessionId: req.principal!.sessionId,
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
        ...(input.totpCode ? { totpCode: input.totpCode } : {}),
        meta: metaFromReq(req),
      });
      res.status(200).json({ changed: true });
    });

    router.get("/security", authenticate, async (req, res) => {
      const overview = await securityService.getSecurityOverview(
        req.principal!.userId,
        req.principal!.sessionId,
      );
      res.status(200).json(overview);
    });

    router.get("/security/events", authenticate, async (req, res) => {
      const { limit, offset } = z
        .object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          offset: z.coerce.number().int().min(0).default(0),
        })
        .parse(req.query);
      const events = await securityService.getSecurityEvents(
        req.principal!.userId,
        limit,
        offset,
      );
      res.status(200).json({ events, limit, offset });
    });

    router.get("/oidc/:provider/start", authRateLimiter, async (req, res) => {
      const { provider } = z.object({ provider: z.string().min(1).max(64) }).parse(req.params);
      const { redirectUri } = z
        .object({ redirectUri: z.string().url().max(512) })
        .parse(req.query);
      const out = await securityService.startOidcAuthorization({
        providerSlug: provider,
        redirectUri,
      });
      res.status(200).json(out);
    });

    router.post("/oidc/:provider/callback", authRateLimiter, async (req, res) => {
      const { provider } = z.object({ provider: z.string().min(1).max(64) }).parse(req.params);
      const input = z
        .object({
          state: z.string().min(10).max(512),
          idToken: z.string().min(20).max(16_384),
        })
        .parse(req.body);
      const bundle = await securityService.verifyOidcIdTokenForCallback({
        providerSlug: provider,
        state: input.state,
        idToken: input.idToken,
        meta: metaFromReq(req),
      });
      setAuthCookies(res, bundle, config);
      res.status(200).json({
        user: bundle.user,
        accessToken: bundle.accessToken,
        refreshToken: bundle.refreshToken,
        expiresInSeconds: bundle.expiresInSeconds,
      });
    });
  }

  return router;
};
