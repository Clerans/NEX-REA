import { randomUUID } from "node:crypto";
import { appError, hashPassword, verifyPassword } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { LoginBruteForceGuard } from "./bruteforce.js";
import { generateOpaqueRefreshToken, hashRefreshToken, signAccessToken } from "./tokens.js";
import { parseUserAgentSummary } from "./securityPrimitives.js";
import type { SecurityService } from "./securityService.js";

export interface AuthContextMeta {
  readonly correlationId: string;
  readonly ipAddress: string;
  readonly userAgent: string | null;
}

export interface AuthTokenBundle {
  readonly mfaRequired?: false;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
  readonly sessionId: string;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly displayName: string;
  };
  readonly defaultWorkspaceId: string | null;
}

export interface MfaChallengeBundle {
  readonly mfaRequired: true;
  readonly mfaEnrollmentRequired: boolean;
  readonly challengeToken: string;
  readonly expiresInSeconds: number;
}

export type LoginResult = AuthTokenBundle | MfaChallengeBundle;

const makePersonalWorkspaceSlug = (userId: string): string => `personal-${userId.slice(0, 8)}-${randomUUID().slice(0, 6)}`;

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly bruteForce: LoginBruteForceGuard,
    private readonly securityService?: SecurityService,
  ) {}

  public async register(
    input: { readonly email: string; readonly password: string; readonly displayName: string },
    meta: AuthContextMeta,
  ): Promise<AuthTokenBundle> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      throw appError("CONFLICT", "An account with this email already exists.", 409);
    }

    const passwordHash = await hashPassword(input.password);
    const refreshToken = generateOpaqueRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + this.config.refreshTokenTtlSeconds * 1000);

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: normalizedEmail,
          passwordHash,
          displayName: input.displayName.trim(),
          lastLoginAt: new Date(),
        },
      });

      const workspace = await tx.workspace.create({
        data: {
          type: "PERSONAL",
          name: `${user.displayName}'s Workspace`,
          slug: makePersonalWorkspaceSlug(user.id),
          ownerUserId: user.id,
          organizationId: null,
        },
      });

      const ua = parseUserAgentSummary(meta.userAgent);
      await tx.session.create({
        data: {
          id: sessionId,
          userId: user.id,
          familyId,
          refreshTokenHash,
          expiresAt,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          deviceBrowser: ua.browser,
          deviceOs: ua.os,
          deviceType: ua.deviceType,
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: workspace.id,
          actorUserId: user.id,
          action: "auth.register",
          resourceType: "user",
          resourceId: user.id,
          correlationId: meta.correlationId,
          ipAddress: meta.ipAddress,
          metadataJson: { workspaceId: workspace.id },
        },
      });

      return { user, workspace };
    });

    const accessToken = signAccessToken(
      { userId: created.user.id, sessionId },
      this.config.sessionSecret,
      this.config.accessTokenTtlSeconds,
    );

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: this.config.accessTokenTtlSeconds,
      sessionId,
      user: {
        id: created.user.id,
        email: created.user.email,
        displayName: created.user.displayName,
      },
      defaultWorkspaceId: created.workspace.id,
    };
  }

  public async login(
    input: { readonly email: string; readonly password: string },
    meta: AuthContextMeta,
  ): Promise<LoginResult> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const guardStatus = await this.bruteForce.checkBlocked(normalizedEmail, meta.ipAddress);
    if (guardStatus.blocked) {
      throw appError(
        "RATE_LIMITED",
        "Too many failed login attempts. Please try again later.",
        429,
        { retryable: true, details: { retryAfterSeconds: guardStatus.retryAfterSeconds } },
      );
    }

    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    const passwordOk = user ? await verifyPassword(input.password, user.passwordHash) : false;

    if (!user || !user.isActive || !passwordOk) {
      const failResult = await this.bruteForce.recordFailure(normalizedEmail, meta.ipAddress);
      await this.prisma.auditLog.create({
        data: {
          actorUserId: user?.id ?? null,
          action: failResult.locked ? "auth.login_locked" : "auth.login_failed",
          resourceType: "user",
          resourceId: user?.id ?? null,
          correlationId: meta.correlationId,
          ipAddress: meta.ipAddress,
          metadataJson: { email: normalizedEmail, attempts: failResult.attempts },
        },
      });
      if (this.securityService) {
        await this.securityService.recordSecurityEvent({
          userId: user?.id ?? null,
          eventType: "LOGIN_FAILURE",
          outcome: failResult.locked ? "BLOCKED" : "FAILURE",
          meta,
          failureReason: failResult.locked ? "brute_force_locked" : "invalid_credentials",
        });
      }
      throw appError("UNAUTHORIZED", "Invalid email or password.", 401);
    }

    await this.bruteForce.clearFailures(normalizedEmail);

    if (this.securityService) {
      const mfaCfg = await this.prisma.userMfaConfiguration.findUnique({
        where: { userId: user.id },
      });
      if (mfaCfg?.status === "ENABLED") {
        const challenge = await this.securityService.createChallenge({
          userId: user.id,
          purpose: "MFA_LOGIN",
          meta,
        });
        return {
          mfaRequired: true,
          mfaEnrollmentRequired: false,
          challengeToken: challenge.challengeToken,
          expiresInSeconds: challenge.expiresInSeconds,
        };
      }
      const orgRequiresMfa = await this.securityService.evaluateOrganizationMfaRequirement(user.id);
      if (orgRequiresMfa) {
        const challenge = await this.securityService.createChallenge({
          userId: user.id,
          purpose: "MFA_ENROLL_REQUIRED",
          meta,
        });
        return {
          mfaRequired: true,
          mfaEnrollmentRequired: true,
          challengeToken: challenge.challengeToken,
          expiresInSeconds: challenge.expiresInSeconds,
        };
      }
    }

    const refreshToken = generateOpaqueRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + this.config.refreshTokenTtlSeconds * 1000);
    const ua = parseUserAgentSummary(meta.userAgent);

    const personalWorkspace = await this.prisma.workspace.findFirst({
      where: { ownerUserId: user.id, type: "PERSONAL" },
      orderBy: { createdAt: "asc" },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });

      await tx.session.create({
        data: {
          id: sessionId,
          userId: user.id,
          familyId,
          refreshTokenHash,
          expiresAt,
          assuranceLevel: "PASSWORD_ONLY",
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          deviceBrowser: ua.browser,
          deviceOs: ua.os,
          deviceType: ua.deviceType,
        },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: personalWorkspace?.id ?? null,
          actorUserId: user.id,
          action: "auth.login_succeeded",
          resourceType: "session",
          resourceId: sessionId,
          correlationId: meta.correlationId,
          ipAddress: meta.ipAddress,
        },
      });
    });

    if (this.securityService) {
      await this.securityService.recordSecurityEvent({
        userId: user.id,
        sessionId,
        eventType: "LOGIN_SUCCESS",
        outcome: "SUCCESS",
        meta,
        metadata: { via: "password" },
      });
    }

    const accessToken = signAccessToken(
      { userId: user.id, sessionId },
      this.config.sessionSecret,
      this.config.accessTokenTtlSeconds,
    );

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: this.config.accessTokenTtlSeconds,
      sessionId,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
      },
      defaultWorkspaceId: personalWorkspace?.id ?? null,
    };
  }

  public async refresh(rawRefreshToken: string, meta: AuthContextMeta): Promise<AuthTokenBundle> {
    if (!rawRefreshToken) {
      throw appError("UNAUTHORIZED", "Refresh token is required.", 401);
    }

    const tokenHash = hashRefreshToken(rawRefreshToken);
    const existing = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      include: { user: true },
    });

    if (!existing) {
      throw appError("UNAUTHORIZED", "Invalid refresh token.", 401);
    }

    // Reuse detection: if an already-rotated or revoked refresh token is presented, revoke the entire token family.
    if (existing.revokedAt !== null || existing.replacedBySessionId !== null) {
      await this.prisma.$transaction(async (tx) => {
        await tx.session.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: "refresh_token_reuse_detected" },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: existing.userId,
            action: "auth.refresh_reuse_detected",
            resourceType: "session_family",
            resourceId: existing.familyId,
            correlationId: meta.correlationId,
            ipAddress: meta.ipAddress,
            metadataJson: { reusedSessionId: existing.id },
          },
        });
      });
      throw appError("UNAUTHORIZED", "Refresh token reuse detected; session family revoked.", 401);
    }

    if (existing.expiresAt.getTime() <= Date.now() || !existing.user.isActive) {
      await this.prisma.session.update({
        where: { id: existing.id },
        data: { revokedAt: new Date(), revokedReason: "expired_or_inactive" },
      });
      throw appError("UNAUTHORIZED", "Session has expired.", 401);
    }

    if (
      this.securityService &&
      existing.assuranceLevel === "PASSWORD_ONLY" &&
      (await this.securityService.evaluateOrganizationMfaRequirement(existing.userId))
    ) {
      throw appError(
        "FORBIDDEN",
        "Organization MFA policy requires multi-factor authentication. Please sign in with MFA.",
        403,
      );
    }

    const nextRefreshToken = generateOpaqueRefreshToken();
    const nextRefreshHash = hashRefreshToken(nextRefreshToken);
    const nextSessionId = randomUUID();
    const nextExpiresAt = new Date(Date.now() + this.config.refreshTokenTtlSeconds * 1000);
    const ua = parseUserAgentSummary(meta.userAgent);

    const personalWorkspace = await this.prisma.workspace.findFirst({
      where: { ownerUserId: existing.userId, type: "PERSONAL" },
      orderBy: { createdAt: "asc" },
    });

    await this.prisma.$transaction(async (tx) => {
      const updatedCount = await tx.session.updateMany({
        where: { id: existing.id, revokedAt: null, replacedBySessionId: null },
        data: {
          revokedAt: new Date(),
          revokedReason: "rotated",
          replacedBySessionId: nextSessionId,
          lastUsedAt: new Date(),
        },
      });

      if (updatedCount.count !== 1) {
        throw appError("UNAUTHORIZED", "Concurrent refresh detected.", 401);
      }

      await tx.session.create({
        data: {
          id: nextSessionId,
          userId: existing.userId,
          familyId: existing.familyId,
          refreshTokenHash: nextRefreshHash,
          expiresAt: nextExpiresAt,
          assuranceLevel: existing.assuranceLevel,
          mfaVerifiedAt: existing.mfaVerifiedAt,
          lastStepUpAt: existing.lastStepUpAt,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          deviceBrowser: ua.browser,
          deviceOs: ua.os,
          deviceType: ua.deviceType,
        },
      });
    });

    const accessToken = signAccessToken(
      { userId: existing.userId, sessionId: nextSessionId },
      this.config.sessionSecret,
      this.config.accessTokenTtlSeconds,
    );

    return {
      accessToken,
      refreshToken: nextRefreshToken,
      expiresInSeconds: this.config.accessTokenTtlSeconds,
      sessionId: nextSessionId,
      user: {
        id: existing.user.id,
        email: existing.user.email,
        displayName: existing.user.displayName,
      },
      defaultWorkspaceId: personalWorkspace?.id ?? null,
    };
  }

  public async logoutSession(sessionId: string, userId: string, meta: AuthContextMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({
        where: { id: sessionId, userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "user_logout" },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: "auth.logout",
          resourceType: "session",
          resourceId: sessionId,
          correlationId: meta.correlationId,
          ipAddress: meta.ipAddress,
        },
      });
    });
  }

  public async revokeAllSessions(userId: string, meta: AuthContextMeta): Promise<number> {
    const res = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "user_revoked_all" },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: "auth.revoke_all_sessions",
          resourceType: "user",
          resourceId: userId,
          correlationId: meta.correlationId,
          ipAddress: meta.ipAddress,
          metadataJson: { revokedCount: updated.count },
        },
      });

      return updated.count;
    });
    return res;
  }
}
