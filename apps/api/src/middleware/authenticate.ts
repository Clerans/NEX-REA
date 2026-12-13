import type { NextFunction, Request, Response } from "express";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import { verifyAccessToken } from "../auth/tokens.js";

export const ACCESS_COOKIE_NAME = "nv_access";
export const REFRESH_COOKIE_NAME = "nv_refresh";

const extractAccessToken = (req: Request): string | null => {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    if (token) return token;
  }
  const cookieToken = (req.cookies as Record<string, unknown> | undefined)?.[ACCESS_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return null;
};

export const createAuthenticateMiddleware = (prisma: PrismaClient, sessionSecret: string) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const rawToken = extractAccessToken(req);
    if (!rawToken) {
      next(appError("UNAUTHORIZED", "Authentication required.", 401));
      return;
    }

    const claims = verifyAccessToken(rawToken, sessionSecret);
    if (!claims) {
      next(appError("UNAUTHORIZED", "Invalid or expired access token.", 401));
      return;
    }

    const session = await prisma.session.findUnique({
      where: { id: claims.sid },
      include: { user: { select: { id: true, email: true, displayName: true, isActive: true } } },
    });

    if (
      !session ||
      session.userId !== claims.sub ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.user.isActive
    ) {
      next(appError("UNAUTHORIZED", "Session is revoked or expired.", 401));
      return;
    }

    req.principal = {
      userId: session.user.id,
      sessionId: session.id,
      email: session.user.email,
      displayName: session.user.displayName,
    };
    next();
  };
