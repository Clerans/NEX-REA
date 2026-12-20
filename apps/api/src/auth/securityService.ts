import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import {
  appError,
  EnvelopeVault,
  hashPassword,
  verifyPassword,
} from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import type { AuthContextMeta, AuthTokenBundle } from "./authService.js";
import { generateOpaqueRefreshToken, hashRefreshToken, signAccessToken } from "./tokens.js";
import {
  buildOtpAuthUri,
  computePkceChallengeS256,
  generateRecoveryCodes,
  generateSecurityToken,
  generateTotpSecret,
  hashRecoveryCode,
  hashSecurityToken,
  parseUserAgentSummary,
  verifyOidcIdToken,
  verifyTotpCode,
} from "./securityPrimitives.js";

export type StepUpAction =
  | "MFA_DISABLE"
  | "RECOVERY_CODES_REGENERATE"
  | "PASSWORD_CHANGE"
  | "EMAIL_CHANGE"
  | "REVOKE_ALL_SESSIONS"
  | "ORG_SECURITY_POLICY_UPDATE";

export interface SecurityEmailNotifier {
  sendVerificationEmail(params: { readonly email: string; readonly token: string }): Promise<void>;
  sendPasswordResetEmail(params: { readonly email: string; readonly token: string }): Promise<void>;
}

export const createNoopSecurityEmailNotifier = (logger: AppLogger): SecurityEmailNotifier => ({
  async sendVerificationEmail({ email }) {
    logger.info({ event: "security.email_verification_dispatched", email }, "Email verification token generated (no SMTP configured)");
  },
  async sendPasswordResetEmail({ email }) {
    logger.info({ event: "security.password_reset_dispatched", email }, "Password reset token generated (no SMTP configured)");
  },
});

export class SecurityService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly vault: EnvelopeVault,
    private readonly redis: Redis,
    private readonly logger: AppLogger,
    private readonly emailNotifier: SecurityEmailNotifier = createNoopSecurityEmailNotifier(logger),
  ) {}

  public async recordSecurityEvent(params: {
    readonly userId?: string | null;
    readonly organizationId?: string | null;
    readonly sessionId?: string | null;
    readonly eventType: string;
    readonly outcome: "SUCCESS" | "FAILURE" | "BLOCKED";
    readonly meta: AuthContextMeta;
    readonly failureReason?: string;
    readonly metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.prisma.loginSecurityEvent.create({
      data: {
        userId: params.userId ?? null,
        organizationId: params.organizationId ?? null,
        sessionId: params.sessionId ?? null,
        eventType: params.eventType,
        outcome: params.outcome,
        correlationId: params.meta.correlationId,
        ipAddress: params.meta.ipAddress,
        userAgent: params.meta.userAgent,
        failureReason: params.failureReason ?? null,
        ...(params.metadata ? { metadataJson: params.metadata as Prisma.InputJsonValue } : {}),
      },
    });
  }

  public async evaluateOrganizationMfaRequirement(userId: string): Promise<boolean> {
    const memberships = await this.prisma.organizationMembership.findMany({
      where: { userId, status: "ACTIVE" },
      include: {
        role: { select: { key: true } },
        organization: { include: { securityPolicy: true } },
      },
    });

    for (const m of memberships) {
      const policy = m.organization.securityPolicy?.mfaPolicy ?? "MFA_OPTIONAL";
      if (policy === "MFA_REQUIRED_FOR_ALL_MEMBERS") return true;
      if (
        policy === "MFA_REQUIRED_FOR_ADMINS" &&
        (m.role.key === "OWNER" || m.role.key === "ADMIN" || m.role.key === "BILLING_ADMIN")
      ) {
        return true;
      }
    }
    return false;
  }

  public async createChallenge(params: {
    readonly userId: string;
    readonly purpose: "MFA_LOGIN" | "MFA_ENROLL_REQUIRED";
    readonly meta: AuthContextMeta;
  }): Promise<{ readonly challengeToken: string; readonly expiresInSeconds: number }> {
    const challengeToken = generateSecurityToken();
    const tokenHash = hashSecurityToken(challengeToken);
    const ttlSec = 600;
    await this.prisma.authenticationChallenge.create({
      data: {
        userId: params.userId,
        tokenHash,
        purpose: params.purpose,
        expiresAt: new Date(Date.now() + ttlSec * 1000),
        ipAddress: params.meta.ipAddress,
        userAgent: params.meta.userAgent,
      },
    });
    return { challengeToken, expiresInSeconds: ttlSec };
  }

  public async enrollMfa(userId: string, email: string) {
    const existing = await this.prisma.userMfaConfiguration.findUnique({ where: { userId } });
    if (existing?.status === "ENABLED") {
      throw appError("CONFLICT", "MFA is already enabled on this account.", 409);
    }

    const secretBase32 = generateTotpSecret();
    const encrypted = await this.vault.encrypt(secretBase32, {
      workspaceId: userId,
      providerId: "mfa-totp",
    });

    await this.prisma.userMfaConfiguration.upsert({
      where: { userId },
      create: {
        userId,
        status: "PENDING_ENROLLMENT",
        kmsProvider: encrypted.kmsProvider,
        kmsKeyId: encrypted.kmsKeyId,
        keyVersion: encrypted.keyVersion,
        encryptedDek: encrypted.encryptedDek,
        dekIv: encrypted.dekIv,
        dekAuthTag: encrypted.dekAuthTag,
        encryptedSecret: encrypted.encryptedSecret,
        secretIv: encrypted.secretIv,
        secretAuthTag: encrypted.secretAuthTag,
      },
      update: {
        status: "PENDING_ENROLLMENT",
        kmsProvider: encrypted.kmsProvider,
        kmsKeyId: encrypted.kmsKeyId,
        keyVersion: encrypted.keyVersion,
        encryptedDek: encrypted.encryptedDek,
        dekIv: encrypted.dekIv,
        dekAuthTag: encrypted.dekAuthTag,
        encryptedSecret: encrypted.encryptedSecret,
        secretIv: encrypted.secretIv,
        secretAuthTag: encrypted.secretAuthTag,
        lastUsedTimeStep: null,
      },
    });

    return {
      status: "PENDING_ENROLLMENT" as const,
      manualSecret: secretBase32,
      otpauthUri: buildOtpAuthUri({
        issuer: "NEXVISION AI",
        accountEmail: email,
        secretBase32,
      }),
    };
  }

  private async decryptUserTotpSecret(
    cfg: {
      readonly userId: string;
      readonly kmsProvider: string;
      readonly kmsKeyId: string;
      readonly keyVersion: number;
      readonly encryptedDek: string;
      readonly dekIv: string;
      readonly dekAuthTag: string;
      readonly encryptedSecret: string;
      readonly secretIv: string;
      readonly secretAuthTag: string;
    },
  ): Promise<string> {
    return this.vault.decrypt(
      {
        kmsProvider: cfg.kmsProvider,
        kmsKeyId: cfg.kmsKeyId,
        keyVersion: cfg.keyVersion,
        encryptedDek: cfg.encryptedDek,
        dekIv: cfg.dekIv,
        dekAuthTag: cfg.dekAuthTag,
        encryptedSecret: cfg.encryptedSecret,
        secretIv: cfg.secretIv,
        secretAuthTag: cfg.secretAuthTag,
        keyMask: "totp",
      },
      { workspaceId: cfg.userId, providerId: "mfa-totp" },
    );
  }

  public async confirmMfaEnrollment(
    userId: string,
    code: string,
    meta: AuthContextMeta,
    sessionId?: string,
  ): Promise<{ readonly recoveryCodes: readonly string[] }> {
    const cfg = await this.prisma.userMfaConfiguration.findUnique({ where: { userId } });
    if (!cfg || cfg.status === "DISABLED") {
      throw appError("VALIDATION_ERROR", "No pending MFA enrollment found.", 400);
    }
    if (cfg.status === "ENABLED") {
      throw appError("CONFLICT", "MFA is already confirmed and enabled.", 409);
    }

    const secretBase32 = await this.decryptUserTotpSecret(cfg);
    const check = verifyTotpCode({ secretBase32, code, lastUsedTimeStep: cfg.lastUsedTimeStep });
    if (!check.valid || check.matchedStep === null) {
      await this.recordSecurityEvent({
        userId,
        sessionId: sessionId ?? null,
        eventType: "MFA_FAILURE",
        outcome: "FAILURE",
        meta,
        failureReason: "invalid_enrollment_totp",
      });
      throw appError("UNAUTHORIZED", "Invalid TOTP verification code.", 401);
    }

    const recoveryCodes = generateRecoveryCodes(10);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.userMfaConfiguration.update({
        where: { userId },
        data: {
          status: "ENABLED",
          enrolledAt: now,
          disabledAt: null,
          lastUsedTimeStep: check.matchedStep,
        },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((rc) => ({
          userId,
          codeHash: hashRecoveryCode(rc, this.config.sessionSecret),
        })),
      });
      if (sessionId) {
        await tx.session.updateMany({
          where: { id: sessionId, userId, revokedAt: null },
          data: { assuranceLevel: "MFA_VERIFIED", mfaVerifiedAt: now },
        });
      }
    });

    await this.recordSecurityEvent({
      userId,
      sessionId: sessionId ?? null,
      eventType: "MFA_ENROLLED",
      outcome: "SUCCESS",
      meta,
    });

    return { recoveryCodes };
  }

  public async verifyMfaChallenge(params: {
    readonly challengeToken: string;
    readonly code?: string;
    readonly recoveryCode?: string;
    readonly meta: AuthContextMeta;
  }): Promise<AuthTokenBundle> {
    const tokenHash = hashSecurityToken(params.challengeToken);
    const challenge = await this.prisma.authenticationChallenge.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!challenge || challenge.consumedAt !== null || challenge.expiresAt.getTime() <= Date.now()) {
      throw appError("UNAUTHORIZED", "Invalid or expired MFA challenge.", 401);
    }
    if (challenge.attemptCount >= 5) {
      await this.recordSecurityEvent({
        userId: challenge.userId,
        eventType: "MFA_FAILURE",
        outcome: "BLOCKED",
        meta: params.meta,
        failureReason: "challenge_max_attempts_exceeded",
      });
      throw appError("RATE_LIMITED", "Too many invalid MFA verification attempts.", 429);
    }

    const cfg = await this.prisma.userMfaConfiguration.findUnique({
      where: { userId: challenge.userId },
    });
    if (!cfg || cfg.status !== "ENABLED") {
      throw appError("UNAUTHORIZED", "MFA is not enabled for this account.", 401);
    }

    let usedRecovery = false;
    let matchedStep: number | null = null;

    if (params.code) {
      const secretBase32 = await this.decryptUserTotpSecret(cfg);
      const totpRes = verifyTotpCode({
        secretBase32,
        code: params.code,
        lastUsedTimeStep: cfg.lastUsedTimeStep,
      });
      if (!totpRes.valid || totpRes.matchedStep === null) {
        await this.prisma.authenticationChallenge.update({
          where: { id: challenge.id },
          data: { attemptCount: { increment: 1 } },
        });
        await this.recordSecurityEvent({
          userId: challenge.userId,
          eventType: "MFA_FAILURE",
          outcome: "FAILURE",
          meta: params.meta,
          failureReason: totpRes.replayed ? "totp_timestep_replayed" : "invalid_totp",
        });
        throw appError("UNAUTHORIZED", "Invalid TOTP verification code.", 401);
      }
      matchedStep = totpRes.matchedStep;
    } else if (params.recoveryCode) {
      const codeHash = hashRecoveryCode(params.recoveryCode, this.config.sessionSecret);
      const claimed = await this.prisma.mfaRecoveryCode.updateMany({
        where: { userId: challenge.userId, codeHash, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        await this.prisma.authenticationChallenge.update({
          where: { id: challenge.id },
          data: { attemptCount: { increment: 1 } },
        });
        await this.recordSecurityEvent({
          userId: challenge.userId,
          eventType: "MFA_FAILURE",
          outcome: "FAILURE",
          meta: params.meta,
          failureReason: "invalid_or_used_recovery_code",
        });
        throw appError("UNAUTHORIZED", "Invalid or already-used recovery code.", 401);
      }
      usedRecovery = true;
    } else {
      throw appError("VALIDATION_ERROR", "Provide either a TOTP code or a recovery code.", 400);
    }

    const now = new Date();
    const refreshToken = generateOpaqueRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const expiresAt = new Date(now.getTime() + this.config.refreshTokenTtlSeconds * 1000);
    const ua = parseUserAgentSummary(params.meta.userAgent);

    const personalWorkspace = await this.prisma.workspace.findFirst({
      where: { ownerUserId: challenge.userId, type: "PERSONAL" },
      orderBy: { createdAt: "asc" },
    });

    await this.prisma.$transaction(async (tx) => {
      const claimedChallenge = await tx.authenticationChallenge.updateMany({
        where: { id: challenge.id, consumedAt: null },
        data: { consumedAt: now },
      });
      if (claimedChallenge.count !== 1) {
        throw appError("UNAUTHORIZED", "MFA challenge has already been used.", 401);
      }
      if (matchedStep !== null) {
        await tx.userMfaConfiguration.update({
          where: { userId: challenge.userId },
          data: { lastUsedTimeStep: matchedStep },
        });
      }
      await tx.user.update({
        where: { id: challenge.userId },
        data: { lastLoginAt: now },
      });
      await tx.session.create({
        data: {
          id: sessionId,
          userId: challenge.userId,
          familyId,
          refreshTokenHash,
          expiresAt,
          assuranceLevel: "MFA_VERIFIED",
          mfaVerifiedAt: now,
          ipAddress: params.meta.ipAddress,
          userAgent: params.meta.userAgent,
          deviceBrowser: ua.browser,
          deviceOs: ua.os,
          deviceType: ua.deviceType,
        },
      });
    });

    await this.recordSecurityEvent({
      userId: challenge.userId,
      sessionId,
      eventType: usedRecovery ? "RECOVERY_CODE_USED" : "MFA_VERIFIED",
      outcome: "SUCCESS",
      meta: params.meta,
    });
    await this.recordSecurityEvent({
      userId: challenge.userId,
      sessionId,
      eventType: "LOGIN_SUCCESS",
      outcome: "SUCCESS",
      meta: params.meta,
      metadata: { via: usedRecovery ? "recovery_code" : "totp" },
    });

    const accessToken = signAccessToken(
      { userId: challenge.userId, sessionId },
      this.config.sessionSecret,
      this.config.accessTokenTtlSeconds,
    );

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: this.config.accessTokenTtlSeconds,
      sessionId,
      user: {
        id: challenge.user.id,
        email: challenge.user.email,
        displayName: challenge.user.displayName,
      },
      defaultWorkspaceId: personalWorkspace?.id ?? null,
    };
  }

  public async assertStepUp(params: {
    readonly userId: string;
    readonly sessionId: string;
    readonly action: StepUpAction;
    readonly currentPassword?: string;
    readonly totpCode?: string;
    readonly meta: AuthContextMeta;
  }): Promise<void> {
    const [user, session, mfa] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: params.userId } }),
      this.prisma.session.findUnique({ where: { id: params.sessionId } }),
      this.prisma.userMfaConfiguration.findUnique({ where: { userId: params.userId } }),
    ]);
    if (!user || !session || session.revokedAt !== null) {
      throw appError("UNAUTHORIZED", "Active session required.", 401);
    }

    if (params.currentPassword) {
      const ok = await verifyPassword(params.currentPassword, user.passwordHash);
      if (!ok) {
        await this.recordSecurityEvent({
          userId: params.userId,
          sessionId: params.sessionId,
          eventType: "STEP_UP_FAILURE",
          outcome: "FAILURE",
          meta: params.meta,
          failureReason: `invalid_password_for_${params.action}`,
        });
        throw appError("UNAUTHORIZED", "Current password verification failed.", 401);
      }
    } else if (!session.mfaVerifiedAt && !session.lastStepUpAt) {
      throw appError("FORBIDDEN", "Recent authentication or current password is required for this operation.", 403);
    }

    if (mfa?.status === "ENABLED") {
      if (!params.totpCode) {
        const recentMfa =
          session.mfaVerifiedAt && Date.now() - session.mfaVerifiedAt.getTime() <= 10 * 60_000;
        if (!recentMfa) {
          throw appError("FORBIDDEN", "TOTP verification code required for step-up authentication.", 403);
        }
      } else {
        const secretBase32 = await this.decryptUserTotpSecret(mfa);
        const totp = verifyTotpCode({
          secretBase32,
          code: params.totpCode,
          lastUsedTimeStep: mfa.lastUsedTimeStep,
        });
        if (!totp.valid || totp.matchedStep === null) {
          throw appError("UNAUTHORIZED", "Invalid TOTP verification code.", 401);
        }
        await this.prisma.userMfaConfiguration.update({
          where: { userId: params.userId },
          data: { lastUsedTimeStep: totp.matchedStep },
        });
      }
    }

    await this.prisma.session.update({
      where: { id: params.sessionId },
      data: { lastStepUpAt: new Date() },
    });
  }

  public async disableMfa(params: {
    readonly userId: string;
    readonly sessionId: string;
    readonly currentPassword: string;
    readonly totpCode?: string;
    readonly meta: AuthContextMeta;
  }): Promise<void> {
    if (await this.evaluateOrganizationMfaRequirement(params.userId)) {
      throw appError(
        "FORBIDDEN",
        "Cannot disable MFA while belonging to an organization that requires MFA.",
        403,
      );
    }

    await this.assertStepUp({
      userId: params.userId,
      sessionId: params.sessionId,
      action: "MFA_DISABLE",
      currentPassword: params.currentPassword,
      ...(params.totpCode ? { totpCode: params.totpCode } : {}),
      meta: params.meta,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.userMfaConfiguration.updateMany({
        where: { userId: params.userId },
        data: { status: "DISABLED", disabledAt: new Date() },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: params.userId } });
    });

    await this.recordSecurityEvent({
      userId: params.userId,
      sessionId: params.sessionId,
      eventType: "MFA_DISABLED",
      outcome: "SUCCESS",
      meta: params.meta,
    });
  }

  public async regenerateRecoveryCodes(params: {
    readonly userId: string;
    readonly sessionId: string;
    readonly currentPassword: string;
    readonly totpCode?: string;
    readonly meta: AuthContextMeta;
  }): Promise<readonly string[]> {
    const cfg = await this.prisma.userMfaConfiguration.findUnique({
      where: { userId: params.userId },
    });
    if (!cfg || cfg.status !== "ENABLED") {
      throw appError("VALIDATION_ERROR", "MFA must be enabled before regenerating recovery codes.", 400);
    }

    await this.assertStepUp({
      userId: params.userId,
      sessionId: params.sessionId,
      action: "RECOVERY_CODES_REGENERATE",
      currentPassword: params.currentPassword,
      ...(params.totpCode ? { totpCode: params.totpCode } : {}),
      meta: params.meta,
    });

    const codes = generateRecoveryCodes(10);
    await this.prisma.$transaction(async (tx) => {
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: params.userId } });
      await tx.mfaRecoveryCode.createMany({
        data: codes.map((rc) => ({
          userId: params.userId,
          codeHash: hashRecoveryCode(rc, this.config.sessionSecret),
        })),
      });
    });

    await this.recordSecurityEvent({
      userId: params.userId,
      sessionId: params.sessionId,
      eventType: "RECOVERY_CODES_REGENERATED",
      outcome: "SUCCESS",
      meta: params.meta,
    });

    return codes;
  }

  public async listSessions(userId: string, currentSessionId: string) {
    const rows = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: "desc" },
    });
    return rows.map((s) => ({
      id: s.id,
      isCurrent: s.id === currentSessionId,
      assuranceLevel: s.assuranceLevel,
      mfaVerifiedAt: s.mfaVerifiedAt,
      deviceBrowser: s.deviceBrowser ?? parseUserAgentSummary(s.userAgent).browser,
      deviceOs: s.deviceOs ?? parseUserAgentSummary(s.userAgent).os,
      deviceType: s.deviceType ?? parseUserAgentSummary(s.userAgent).deviceType,
      ipAddress: s.ipAddress,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
    }));
  }

  public async revokeSession(userId: string, targetSessionId: string, meta: AuthContextMeta): Promise<void> {
    const res = await this.prisma.session.updateMany({
      where: { id: targetSessionId, userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: "user_revoked_session" },
    });
    if (res.count === 0) {
      throw appError("NOT_FOUND", "Active session not found.", 404);
    }
    await this.recordSecurityEvent({
      userId,
      sessionId: targetSessionId,
      eventType: "SESSION_REVOKED",
      outcome: "SUCCESS",
      meta,
    });
  }

  public async revokeOtherSessions(
    userId: string,
    currentSessionId: string,
    meta: AuthContextMeta,
  ): Promise<number> {
    const res = await this.prisma.session.updateMany({
      where: { userId, id: { not: currentSessionId }, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: "user_revoked_others" },
    });
    await this.recordSecurityEvent({
      userId,
      sessionId: currentSessionId,
      eventType: "ALL_SESSIONS_REVOKED",
      outcome: "SUCCESS",
      meta,
      metadata: { scope: "other_sessions", revokedCount: res.count },
    });
    return res.count;
  }

  public async requestEmailVerification(userId: string, meta: AuthContextMeta) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw appError("NOT_FOUND", "User not found.", 404);
    if (user.emailVerifiedAt) {
      return { alreadyVerified: true, sent: false };
    }

    const token = generateSecurityToken();
    const tokenHash = hashSecurityToken(token);
    await this.prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.updateMany({
        where: { userId, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.emailVerificationToken.create({
        data: {
          userId,
          email: user.email,
          tokenHash,
          expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
        },
      });
    });

    await this.emailNotifier.sendVerificationEmail({ email: user.email, token });
    await this.recordSecurityEvent({
      userId,
      eventType: "EMAIL_VERIFICATION_REQUESTED",
      outcome: "SUCCESS",
      meta,
    });

    return {
      alreadyVerified: false,
      sent: true,
      ...(this.config.nodeEnv === "test" ? { testVerificationToken: token } : {}),
    };
  }

  public async confirmEmailVerification(userId: string, token: string, meta: AuthContextMeta) {
    const tokenHash = hashSecurityToken(token);
    const now = new Date();
    const row = await this.prisma.emailVerificationToken.findUnique({ where: { tokenHash } });
    if (!row || row.userId !== userId || row.consumedAt !== null || row.expiresAt <= now) {
      throw appError("VALIDATION_ERROR", "Invalid or expired email verification token.", 400);
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.email !== row.email) {
      throw appError("FORBIDDEN", "Email verification token does not match current account email.", 403);
    }

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.emailVerificationToken.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: now },
      });
      if (claimed.count !== 1) {
        throw appError("CONFLICT", "Verification token has already been used.", 409);
      }
      await tx.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: now },
      });
    });

    await this.recordSecurityEvent({
      userId,
      eventType: "EMAIL_VERIFIED",
      outcome: "SUCCESS",
      meta,
    });

    return { verified: true, emailVerifiedAt: now };
  }

  public async requestPasswordReset(email: string, meta: AuthContextMeta) {
    const normalized = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: normalized } });
    let testResetToken: string | undefined;

    if (user && user.isActive) {
      const token = generateSecurityToken();
      const tokenHash = hashSecurityToken(token);
      await this.prisma.$transaction(async (tx) => {
        await tx.passwordResetToken.updateMany({
          where: { userId: user.id, consumedAt: null },
          data: { consumedAt: new Date() },
        });
        await tx.passwordResetToken.create({
          data: {
            userId: user.id,
            tokenHash,
            expiresAt: new Date(Date.now() + 30 * 60_000),
          },
        });
      });
      await this.emailNotifier.sendPasswordResetEmail({ email: user.email, token });
      await this.recordSecurityEvent({
        userId: user.id,
        eventType: "ACCOUNT_RECOVERY_REQUESTED",
        outcome: "SUCCESS",
        meta,
      });
      if (this.config.nodeEnv === "test") {
        testResetToken = token;
      }
    }

    return {
      accepted: true,
      message: "If an account with that email exists, password reset instructions have been issued.",
      ...(testResetToken ? { testResetToken } : {}),
    };
  }

  public async confirmPasswordReset(params: {
    readonly token: string;
    readonly newPassword: string;
    readonly meta: AuthContextMeta;
  }) {
    const tokenHash = hashSecurityToken(params.token);
    const now = new Date();
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!row || row.consumedAt !== null || row.expiresAt <= now) {
      throw appError("VALIDATION_ERROR", "Invalid or expired password reset token.", 400);
    }

    const newHash = await hashPassword(params.newPassword);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: now },
      });
      if (claimed.count !== 1) {
        throw appError("CONFLICT", "Password reset token has already been used.", 409);
      }
      await tx.user.update({
        where: { id: row.userId },
        data: { passwordHash: newHash, passwordChangedAt: now },
      });
      await tx.session.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: "password_reset" },
      });
    });

    await this.recordSecurityEvent({
      userId: row.userId,
      eventType: "PASSWORD_RESET",
      outcome: "SUCCESS",
      meta: params.meta,
    });

    return { reset: true };
  }

  public async changePassword(params: {
    readonly userId: string;
    readonly sessionId: string;
    readonly currentPassword: string;
    readonly newPassword: string;
    readonly totpCode?: string;
    readonly meta: AuthContextMeta;
  }) {
    await this.assertStepUp({
      userId: params.userId,
      sessionId: params.sessionId,
      action: "PASSWORD_CHANGE",
      currentPassword: params.currentPassword,
      ...(params.totpCode ? { totpCode: params.totpCode } : {}),
      meta: params.meta,
    });

    const newHash = await hashPassword(params.newPassword);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: params.userId },
        data: { passwordHash: newHash, passwordChangedAt: now },
      });
      await tx.session.updateMany({
        where: { userId: params.userId, id: { not: params.sessionId }, revokedAt: null },
        data: { revokedAt: now, revokedReason: "password_changed" },
      });
    });

    await this.recordSecurityEvent({
      userId: params.userId,
      sessionId: params.sessionId,
      eventType: "PASSWORD_CHANGED",
      outcome: "SUCCESS",
      meta: params.meta,
    });
  }

  public async getSecurityOverview(userId: string, sessionId: string) {
    const [user, mfa, recoveryCount, session, orgMfaRequired, activeSessionCount] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, emailVerifiedAt: true, passwordChangedAt: true, lastLoginAt: true },
      }),
      this.prisma.userMfaConfiguration.findUnique({
        where: { userId },
        select: { status: true, enrolledAt: true },
      }),
      this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } }),
      this.prisma.session.findUnique({
        where: { id: sessionId },
        select: { assuranceLevel: true, mfaVerifiedAt: true, lastStepUpAt: true },
      }),
      this.evaluateOrganizationMfaRequirement(userId),
      this.prisma.session.count({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } } }),
    ]);

    return {
      user,
      mfa: {
        status: mfa?.status ?? "DISABLED",
        enrolledAt: mfa?.enrolledAt ?? null,
        remainingRecoveryCodes: recoveryCount,
        enforcedByOrganization: orgMfaRequired,
      },
      session: {
        assuranceLevel: session?.assuranceLevel ?? "PASSWORD_ONLY",
        mfaVerifiedAt: session?.mfaVerifiedAt ?? null,
        lastStepUpAt: session?.lastStepUpAt ?? null,
        activeSessionCount,
      },
    };
  }

  public async getSecurityEvents(userId: string, limit = 50, offset = 0) {
    return this.prisma.loginSecurityEvent.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: Math.min(100, Math.max(1, limit)),
      skip: Math.max(0, offset),
    });
  }

  public async getOrganizationSecurityPolicy(organizationId: string) {
    const row = await this.prisma.organizationSecurityPolicy.findUnique({
      where: { organizationId },
    });
    return (
      row ?? {
        organizationId,
        mfaPolicy: "MFA_OPTIONAL" as const,
        requireVerifiedEmail: false,
        sessionMaxAgeHours: 168,
        stepUpTtlMinutes: 10,
      }
    );
  }

  public async updateOrganizationSecurityPolicy(params: {
    readonly organizationId: string;
    readonly actorUserId: string;
    readonly sessionId: string;
    readonly mfaPolicy?: "MFA_OPTIONAL" | "MFA_REQUIRED_FOR_ADMINS" | "MFA_REQUIRED_FOR_ALL_MEMBERS";
    readonly requireVerifiedEmail?: boolean;
    readonly sessionMaxAgeHours?: number;
    readonly stepUpTtlMinutes?: number;
    readonly meta: AuthContextMeta;
  }) {
    const saved = await this.prisma.organizationSecurityPolicy.upsert({
      where: { organizationId: params.organizationId },
      create: {
        organizationId: params.organizationId,
        mfaPolicy: params.mfaPolicy ?? "MFA_OPTIONAL",
        requireVerifiedEmail: params.requireVerifiedEmail ?? false,
        sessionMaxAgeHours: params.sessionMaxAgeHours ?? 168,
        stepUpTtlMinutes: params.stepUpTtlMinutes ?? 10,
        updatedById: params.actorUserId,
      },
      update: {
        ...(params.mfaPolicy !== undefined ? { mfaPolicy: params.mfaPolicy } : {}),
        ...(params.requireVerifiedEmail !== undefined
          ? { requireVerifiedEmail: params.requireVerifiedEmail }
          : {}),
        ...(params.sessionMaxAgeHours !== undefined
          ? { sessionMaxAgeHours: params.sessionMaxAgeHours }
          : {}),
        ...(params.stepUpTtlMinutes !== undefined
          ? { stepUpTtlMinutes: params.stepUpTtlMinutes }
          : {}),
        updatedById: params.actorUserId,
      },
    });

    await this.recordSecurityEvent({
      userId: params.actorUserId,
      organizationId: params.organizationId,
      sessionId: params.sessionId,
      eventType: "ORGANIZATION_MFA_POLICY_CHANGED",
      outcome: "SUCCESS",
      meta: params.meta,
      metadata: {
        mfaPolicy: saved.mfaPolicy,
        requireVerifiedEmail: saved.requireVerifiedEmail,
      },
    });

    return saved;
  }

  public async startOidcAuthorization(params: {
    readonly providerSlug: string;
    readonly redirectUri: string;
  }) {
    const idp = await this.prisma.federatedIdentityProvider.findUnique({
      where: { slug: params.providerSlug },
    });
    if (!idp || !idp.enabled) {
      throw appError("NOT_FOUND", "Configured OIDC identity provider not found or disabled.", 404);
    }

    const state = generateSecurityToken();
    const nonce = generateSecurityToken();
    const codeVerifier = generateSecurityToken();
    const codeChallenge = computePkceChallengeS256(codeVerifier);

    await this.redis.set(
      `oidc:state:${state}`,
      JSON.stringify({
        providerId: idp.id,
        providerSlug: idp.slug,
        nonce,
        codeVerifier,
        redirectUri: params.redirectUri,
      }),
      "EX",
      600,
    );

    const url = new URL(`${idp.issuerUrl.replace(/\/+$/, "")}/authorize`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", idp.clientId);
    url.searchParams.set("redirect_uri", params.redirectUri);
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    return { authorizationUrl: url.toString(), state, nonce };
  }

  public async verifyOidcIdTokenForCallback(params: {
    readonly providerSlug: string;
    readonly state: string;
    readonly idToken: string;
    readonly meta: AuthContextMeta;
  }): Promise<AuthTokenBundle> {
    const rawState = await this.redis.get(`oidc:state:${params.state}`);
    if (!rawState) {
      throw appError("UNAUTHORIZED", "Invalid or expired OIDC state.", 401);
    }
    await this.redis.del(`oidc:state:${params.state}`);

    const parsedState = JSON.parse(rawState) as {
      providerId: string;
      providerSlug: string;
      nonce: string;
    };
    if (parsedState.providerSlug !== params.providerSlug) {
      throw appError("UNAUTHORIZED", "OIDC provider state mismatch.", 401);
    }

    const idp = await this.prisma.federatedIdentityProvider.findUnique({
      where: { id: parsedState.providerId },
    });
    if (!idp || !idp.enabled || !idp.jwksJson) {
      throw appError("FORBIDDEN", "OIDC provider JWKS not configured.", 403);
    }

    const claims = verifyOidcIdToken({
      idToken: params.idToken,
      jwks: idp.jwksJson as unknown as Parameters<typeof verifyOidcIdToken>[0]["jwks"],
      expectedIssuer: idp.issuerUrl,
      expectedAudience: idp.clientId,
      expectedNonce: parsedState.nonce,
    });

    const linked = await this.prisma.federatedIdentity.findUnique({
      where: { providerId_subject: { providerId: idp.id, subject: claims.sub } },
      include: { user: true },
    });

    let user = linked?.user ?? null;
    if (!user) {
      if (!idp.allowAutoLink || !claims.email || claims.email_verified !== true) {
        await this.recordSecurityEvent({
          organizationId: idp.organizationId,
          eventType: "FEDERATED_LOGIN_FAILURE",
          outcome: "BLOCKED",
          meta: params.meta,
          failureReason: "no_linked_identity_and_auto_link_disallowed",
        });
        throw appError(
          "FORBIDDEN",
          "No linked account found; unsafe unverified email auto-linking is prohibited.",
          403,
        );
      }
      const existingByEmail = await this.prisma.user.findUnique({
        where: { email: claims.email.toLowerCase() },
      });
      if (!existingByEmail) {
        throw appError("FORBIDDEN", "Federated user is not provisioned in this workspace.", 403);
      }
      await this.prisma.federatedIdentity.create({
        data: {
          userId: existingByEmail.id,
          providerId: idp.id,
          subject: claims.sub,
          email: claims.email.toLowerCase(),
          emailVerified: true,
        },
      });
      user = existingByEmail;
    }

    if (!user.isActive) {
      throw appError("FORBIDDEN", "User account is inactive.", 403);
    }

    if (idp.organizationId) {
      const mem = await this.prisma.organizationMembership.findUnique({
        where: { organizationId_userId: { organizationId: idp.organizationId, userId: user.id } },
      });
      if (!mem) {
        throw appError("FORBIDDEN", "User is not a member of the federated organization.", 403);
      }
    }

    const now = new Date();
    const refreshToken = generateOpaqueRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const expiresAt = new Date(now.getTime() + this.config.refreshTokenTtlSeconds * 1000);
    const ua = parseUserAgentSummary(params.meta.userAgent);

    await this.prisma.session.create({
      data: {
        id: sessionId,
        userId: user.id,
        familyId,
        refreshTokenHash,
        expiresAt,
        assuranceLevel: "FEDERATED_AUTHENTICATED",
        ipAddress: params.meta.ipAddress,
        userAgent: params.meta.userAgent,
        deviceBrowser: ua.browser,
        deviceOs: ua.os,
        deviceType: ua.deviceType,
      },
    });

    await this.recordSecurityEvent({
      userId: user.id,
      organizationId: idp.organizationId,
      sessionId,
      eventType: "FEDERATED_LOGIN_SUCCESS",
      outcome: "SUCCESS",
      meta: params.meta,
    });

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
      defaultWorkspaceId: null,
    };
  }
}
