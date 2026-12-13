import { Router, type Response } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { AppConfig } from "../config/env.js";
import type { AuthService, AuthTokenBundle } from "../auth/authService.js";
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
  readonly config: AppConfig;
  readonly authenticate: RequestHandler;
  readonly authRateLimiter: RequestHandler;
}): Router => {
  const { authService, config, authenticate, authRateLimiter } = params;
  const router = Router();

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
    const bundle = await authService.login(input, {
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

  return router;
};
