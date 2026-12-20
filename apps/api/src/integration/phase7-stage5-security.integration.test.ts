import "dotenv/config";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { Express } from "express";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "../config/env.js";
import { createPrismaDatabase, type PrismaDatabaseHandle } from "../db/prisma.js";
import { ensureBaselineSeedData } from "../db/seed.js";
import { createRedisClient } from "../redis/client.js";
import { createAppWithRuntime } from "../app.js";
import { generateTotpCodeForStep } from "../auth/securityPrimitives.js";

describe("Phase 7 Stage 5 Enterprise Security, MFA, Session & Identity Governance Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const createdIdpIds: string[] = [];

  beforeAll(async () => {
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const logger = createLogger({ level: "silent", environment: "test" });
    db = createPrismaDatabase(config.databaseUrl);
    await ensureBaselineSeedData(db.prisma);
    redis = createRedisClient(config.redisUrl, logger);

    const runtime = createAppWithRuntime({
      config,
      prisma: db.prisma,
      redis,
      logger,
    });
    app = runtime.app;
    closeRuntime = runtime.closeRuntime;
  });

  afterAll(async () => {
    if (createdIdpIds.length > 0) {
      await db.prisma.federatedIdentityProvider
        .deleteMany({ where: { id: { in: createdIdpIds } } })
        .catch(() => undefined);
    }
    if (createdOrgIds.length > 0) {
      await db.prisma.organization
        .deleteMany({ where: { id: { in: createdOrgIds } } })
        .catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user
        .deleteMany({ where: { id: { in: createdUserIds } } })
        .catch(() => undefined);
    }
    await closeRuntime?.();
    await redis?.quit();
    await db?.close();
  });

  const registerUser = async (suffix: string) => {
    const agent = request.agent(app);
    const email = `stage5-${runTag}-${suffix}@nexvision.test`;
    const res = await agent.post("/api/v1/auth/register").send({
      email,
      password: "StrongPassword!12345",
      displayName: `Stage5 ${suffix}`,
    });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return {
      agent,
      userId: res.body.user.id as string,
      email,
      refreshToken: res.body.refreshToken as string,
    };
  };

  it("enforces TOTP MFA, encrypted secrets, single-use recovery codes, session revocation, org MFA policy, email/password recovery, and OIDC JWKS validation", async () => {
    const userA = await registerUser("alice");
    const userB = await registerUser("bob");

    // 1. Enroll MFA & verify secret is encrypted at rest
    const enrollRes = await userA.agent.post("/api/v1/auth/mfa/enroll");
    expect(enrollRes.status).toBe(200);
    const secret = enrollRes.body.manualSecret as string;
    expect(enrollRes.body.otpauthUri).toContain("otpauth://totp/");

    const mfaRowPending = await db.prisma.userMfaConfiguration.findUnique({
      where: { userId: userA.userId },
    });
    expect(mfaRowPending?.status).toBe("PENDING_ENROLLMENT");
    expect(mfaRowPending?.encryptedSecret).not.toContain(secret);

    // Invalid TOTP fails confirmation
    const badConfirm = await userA.agent.post("/api/v1/auth/mfa/confirm").send({ code: "000000" });
    expect(badConfirm.status).toBe(401);

    // Valid TOTP confirms & issues 10 single-use recovery codes
    const step0 = Math.floor(Date.now() / 1000 / 30);
    const confirmRes = await userA.agent
      .post("/api/v1/auth/mfa/confirm")
      .send({ code: generateTotpCodeForStep(secret, step0) });
    expect(confirmRes.status).toBe(200);
    const recoveryCodes = confirmRes.body.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);

    // 2. MFA Login Challenge Flow (no session issued until challenge verified)
    const freshAgent = request.agent(app);
    const loginChallengeRes = await freshAgent.post("/api/v1/auth/login").send({
      email: userA.email,
      password: "StrongPassword!12345",
    });
    expect(loginChallengeRes.status).toBe(200);
    expect(loginChallengeRes.body.mfaRequired).toBe(true);
    const challengeToken = loginChallengeRes.body.challengeToken as string;

    // Partially authenticated client cannot access /auth/me
    expect((await freshAgent.get("/api/v1/auth/me")).status).toBe(401);

    // Concurrent recovery code usage: 1 succeeds, 1 fails
    const loginChallenge2 = await request(app).post("/api/v1/auth/login").send({
      email: userA.email,
      password: "StrongPassword!12345",
    });
    const [rc1, rc2] = await Promise.all([
      freshAgent
        .post("/api/v1/auth/mfa/verify")
        .send({ challengeToken, recoveryCode: recoveryCodes[0] }),
      request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ challengeToken: loginChallenge2.body.challengeToken, recoveryCode: recoveryCodes[0] }),
    ]);
    const statuses = [rc1.status, rc2.status].sort();
    expect(statuses).toEqual([200, 401]);

    // Replaying the same challenge token must fail
    const replayRes = await freshAgent
      .post("/api/v1/auth/mfa/verify")
      .send({ challengeToken, recoveryCode: recoveryCodes[1] });
    expect(replayRes.status).toBe(401);

    // 3. Session visibility, individual revocation & refresh-after-revocation blocking
    const sessionsRes = await userA.agent.get("/api/v1/auth/sessions");
    expect(sessionsRes.status).toBe(200);
    expect(sessionsRes.body.sessions.length).toBeGreaterThanOrEqual(1);

    const otherSessionLogin = await request(app).post("/api/v1/auth/login").send({
      email: userB.email,
      password: "StrongPassword!12345",
    });
    expect(otherSessionLogin.status).toBe(200);
    const userBSecondRefresh = otherSessionLogin.body.refreshToken as string;

    const userBSessions = await userB.agent.get("/api/v1/auth/sessions");
    const targetToRevoke = (userBSessions.body.sessions as Array<{ id: string; isCurrent: boolean }>).find(
      (s) => !s.isCurrent,
    )!;
    const delRes = await userB.agent.delete(`/api/v1/auth/sessions/${targetToRevoke.id}`);
    expect(delRes.status).toBe(204);

    // Refreshing the revoked session MUST fail (cannot bypass revocation via refresh token)
    const refreshRevokedRes = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: userBSecondRefresh });
    expect(refreshRevokedRes.status).toBe(401);

    // 4. Organization MFA Policy Enforcement & Refresh Bypass Prevention
    const orgRes = await userA.agent.post("/api/v1/organizations").send({
      name: `Stage5 Org ${runTag}`,
      slug: `stage5-org-${runTag}`,
    });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    createdOrgIds.push(orgId);

    // Invite/add userB to org or check unauthorized policy edit first
    expect(
      (
        await userB.agent
          .patch(`/api/v1/organizations/${orgId}/security/policy`)
          .send({ mfaPolicy: "MFA_REQUIRED_FOR_ALL_MEMBERS" })
      ).status,
    ).toBe(403);

    const policyPatch = await userA.agent
      .patch(`/api/v1/organizations/${orgId}/security/policy`)
      .send({ mfaPolicy: "MFA_REQUIRED_FOR_ALL_MEMBERS" });
    expect(policyPatch.status).toBe(200);
    expect(policyPatch.body.policy.mfaPolicy).toBe("MFA_REQUIRED_FOR_ALL_MEMBERS");

    // Add userB as member -> userB's PASSWORD_ONLY refresh must now be blocked (403)
    const memberRole = await db.prisma.role.findFirst({
      where: { key: "MEMBER", isSystem: true, organizationId: null },
    });
    await db.prisma.organizationMembership.create({
      data: { organizationId: orgId, userId: userB.userId, roleId: memberRole!.id, status: "ACTIVE" },
    });
    const blockedRefresh = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: userB.refreshToken });
    expect(blockedRefresh.status).toBe(403);

    // 5. Email Verification & Password Reset
    const evReq = await userA.agent.post("/api/v1/auth/email/verification/request");
    expect(evReq.status).toBe(200);
    const evToken = evReq.body.testVerificationToken as string;
    expect(evToken).toBeTruthy();

    // Wrong user cannot consume userA's verification token
    expect(
      (await userB.agent.post("/api/v1/auth/email/verification/confirm").send({ token: evToken }))
        .status,
    ).toBe(400);

    const evConfirm = await userA.agent
      .post("/api/v1/auth/email/verification/confirm")
      .send({ token: evToken });
    expect(evConfirm.status).toBe(200);
    expect(evConfirm.body.verified).toBe(true);

    // Password reset (generic for unknown email, revokes active sessions for real user)
    const unknownReset = await request(app)
      .post("/api/v1/auth/password/reset/request")
      .send({ email: "nonexistent@nexvision.test" });
    expect(unknownReset.status).toBe(200);

    const resetReq = await request(app)
      .post("/api/v1/auth/password/reset/request")
      .send({ email: userB.email });
    expect(resetReq.status).toBe(200);
    const resetConfirm = await request(app)
      .post("/api/v1/auth/password/reset/confirm")
      .send({ token: resetReq.body.testResetToken, newPassword: "NewStrongPassword!98765" });
    expect(resetConfirm.status).toBe(200);

    // userB's old session must now be rejected on /auth/me
    expect((await userB.agent.get("/api/v1/auth/me")).status).toBe(401);

    // 6. OIDC PKCE + RS256 JWKS Validation + Unsafe Auto-Link Rejection
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "idp-k1", alg: "RS256" };
    const idpSlug = `oidc-${runTag}`;
    const idp = await db.prisma.federatedIdentityProvider.create({
      data: {
        slug: idpSlug,
        displayName: "Test OIDC IdP",
        issuerUrl: "https://idp.stage5.test",
        clientId: "nexvision-stage5",
        jwksJson: [jwk],
        allowAutoLink: false,
        enabled: true,
      },
    });
    createdIdpIds.push(idp.id);

    const startOidc = await request(app)
      .get(`/api/v1/auth/oidc/${idpSlug}/start`)
      .query({ redirectUri: "https://app.nexvision.test/callback" });
    expect(startOidc.status).toBe(200);

    const signIdToken = (nonce: string) => {
      const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "idp-k1" })).toString(
        "base64url",
      );
      const p = Buffer.from(
        JSON.stringify({
          iss: "https://idp.stage5.test",
          aud: "nexvision-stage5",
          sub: `sub-${runTag}`,
          nonce,
          exp: Math.floor(Date.now() / 1000) + 300,
          email: userA.email,
          email_verified: true,
        }),
      ).toString("base64url");
      const signer = createSign("SHA256");
      signer.update(`${h}.${p}`);
      signer.end();
      return `${h}.${p}.${signer.sign(privateKey).toString("base64url")}`;
    };

    // Unlinked account with allowAutoLink: false must fail (403)
    const unlinkedRes = await request(app)
      .post(`/api/v1/auth/oidc/${idpSlug}/callback`)
      .send({
        state: startOidc.body.state,
        idToken: signIdToken(startOidc.body.nonce),
      });
    expect(unlinkedRes.status).toBe(403);

    // 7. Security Events & Overview
    const [secOverview, secEvents] = await Promise.all([
      userA.agent.get("/api/v1/auth/security"),
      userA.agent.get("/api/v1/auth/security/events"),
    ]);
    expect(secOverview.status).toBe(200);
    expect(secOverview.body.mfa.status).toBe("ENABLED");
    expect(secEvents.status).toBe(200);
    expect(secEvents.body.events.length).toBeGreaterThanOrEqual(3);
  }, 45_000);
});
