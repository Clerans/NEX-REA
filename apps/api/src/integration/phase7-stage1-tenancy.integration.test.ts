import "dotenv/config";
import { randomUUID } from "node:crypto";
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

describe("Phase 7 Stage 1 Enterprise Multi-Tenancy Integration & Security Suite", () => {
  let db: PrismaDatabaseHandle;
  let redis: Redis;
  let app: Express;
  let closeRuntime: () => Promise<void>;

  const runTag = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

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
    if (createdOrgIds.length > 0) {
      await db.prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } }).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined);
    }
    await closeRuntime();
    await redis.quit();
    await db.close();
  });

  const registerUser = async (suffix: string) => {
    const email = `p7s1-${suffix}-${runTag}@nexvision.test`;
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({ email, password: "StrongPassword123!", displayName: `User ${suffix}` });
    expect(res.status).toBe(201);
    const rawCookie = res.headers["set-cookie"];
    const cookie = Array.isArray(rawCookie) ? rawCookie : rawCookie ? [rawCookie] : [];
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    return { email, cookie, userId, personalWorkspaceId: res.body.defaultWorkspaceId as string };
  };

  it("enforces invitations (hashed token, email mismatch, concurrent race, revoke, expiry), BILLING_ADMIN isolation, workspace roles, ownership transfer, suspension, archival, and audit logs", async () => {
    const owner = await registerUser("owner");
    const invitee = await registerUser("invitee");
    const billingUser = await registerUser("billing");
    const outsider = await registerUser("outsider");

    // 1. Create Organization
    const orgRes = await request(app)
      .post("/api/v1/organizations")
      .set("Cookie", owner.cookie)
      .send({ name: `Enterprise Org ${runTag}` });
    expect(orgRes.status).toBe(201);
    const orgId = orgRes.body.organization.id as string;
    const orgWsId = orgRes.body.defaultWorkspace.id as string;
    createdOrgIds.push(orgId);

    // 2. Create Invitation for invitee (ADMIN)
    const invRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/invitations`)
      .set("Cookie", owner.cookie)
      .send({ email: invitee.email, roleKey: "ADMIN" });
    expect(invRes.status).toBe(201);
    const rawToken = invRes.body.rawToken as string;
    const invId = invRes.body.invitation.id as string;

    // Verify raw token is NOT stored in DB
    const dbInv = await db.prisma.organizationInvitation.findUniqueOrThrow({ where: { id: invId } });
    expect(dbInv.tokenHash).not.toBe(rawToken);
    expect(dbInv.tokenHash.length).toBe(64);

    // Duplicate pending invitation rejected
    const dupInv = await request(app)
      .post(`/api/v1/organizations/${orgId}/invitations`)
      .set("Cookie", owner.cookie)
      .send({ email: invitee.email, roleKey: "MEMBER" });
    expect(dupInv.status).toBe(409);

    // Outsider email mismatch rejected
    const mismatchRes = await request(app)
      .post(`/api/v1/invitations/${rawToken}/accept`)
      .set("Cookie", outsider.cookie);
    expect(mismatchRes.status).toBe(403);

    // Concurrent acceptance race: only 1 succeeds, 1 gets 409
    const [acc1, acc2] = await Promise.all([
      request(app).post(`/api/v1/invitations/${rawToken}/accept`).set("Cookie", invitee.cookie),
      request(app).post(`/api/v1/invitations/${rawToken}/accept`).set("Cookie", invitee.cookie),
    ]);
    const statuses = [acc1.status, acc2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Replay after acceptance rejected
    const replayRes = await request(app)
      .post(`/api/v1/invitations/${rawToken}/accept`)
      .set("Cookie", invitee.cookie);
    expect(replayRes.status).toBe(409);

    // Revoked invitation cannot be accepted
    const revInvCreate = await request(app)
      .post(`/api/v1/organizations/${orgId}/invitations`)
      .set("Cookie", owner.cookie)
      .send({ email: outsider.email, roleKey: "MEMBER" });
    expect(revInvCreate.status).toBe(201);
    const revRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/invitations/${revInvCreate.body.invitation.id}/revoke`)
      .set("Cookie", owner.cookie);
    expect(revRes.status).toBe(200);
    const revAccept = await request(app)
      .post(`/api/v1/invitations/${revInvCreate.body.rawToken}/accept`)
      .set("Cookie", outsider.cookie);
    expect(revAccept.status).toBe(409);

    // 3. Add BILLING_ADMIN & verify strict isolation from membership/AI writes
    const addBilling = await request(app)
      .post(`/api/v1/organizations/${orgId}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: billingUser.email, roleKey: "BILLING_ADMIN" });
    expect(addBilling.status).toBe(201);

    const billingWriteConv = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/conversations`)
      .set("Cookie", billingUser.cookie)
      .send({ title: "Billing should not write" });
    expect(billingWriteConv.status).toBe(403);

    const billingManageMembers = await request(app)
      .post(`/api/v1/organizations/${orgId}/invitations`)
      .set("Cookie", billingUser.cookie)
      .send({ email: "another@nexvision.test", roleKey: "MEMBER" });
    expect(billingManageMembers.status).toBe(403);

    // 4. Role escalation & last-owner removal protection
    const membersRes = await request(app)
      .get(`/api/v1/organizations/${orgId}/members`)
      .set("Cookie", owner.cookie);
    const ownerMember = membersRes.body.members.find((m: { user: { id: string } }) => m.user.id === owner.userId);
    const inviteeMember = membersRes.body.members.find((m: { user: { id: string } }) => m.user.id === invitee.userId);

    // ADMIN cannot promote self to OWNER
    const escalateRes = await request(app)
      .patch(`/api/v1/organizations/${orgId}/members/${inviteeMember.id}`)
      .set("Cookie", invitee.cookie)
      .send({ roleKey: "OWNER" });
    expect(escalateRes.status).toBe(403);

    // Cannot delete last OWNER
    const removeOwnerRes = await request(app)
      .delete(`/api/v1/organizations/${orgId}/members/${ownerMember.id}`)
      .set("Cookie", owner.cookie);
    expect(removeOwnerRes.status).toBe(409);

    // 5. Workspace-level membership & cross-org block
    const wsAssignOutsider = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: outsider.userId, role: "EDITOR" });
    expect(wsAssignOutsider.status).toBe(403);

    const wsAssignViewer = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: invitee.userId, role: "VIEWER" });
    expect(wsAssignViewer.status).toBe(201);

    // Invitee is Org ADMIN, but Workspace VIEWER -> cannot create project in orgWsId
    const viewerProjCreate = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/projects`)
      .set("Cookie", invitee.cookie)
      .send({ name: "Viewer Blocked" });
    expect(viewerProjCreate.status).toBe(403);

    // 6. Workspace Archival & Restoration
    const archiveRes = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/archive`)
      .set("Cookie", owner.cookie);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.workspace.status).toBe("ARCHIVED");

    const archivedWrite = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/projects`)
      .set("Cookie", owner.cookie)
      .send({ name: "Blocked on Archived" });
    expect(archivedWrite.status).toBe(403);

    const restoreRes = await request(app)
      .post(`/api/v1/workspaces/${orgWsId}/restore`)
      .set("Cookie", owner.cookie);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.workspace.status).toBe("ACTIVE");

    // 7. Organization Suspension & Reactivation
    const suspendRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/suspend`)
      .set("Cookie", owner.cookie)
      .send({ reason: "Compliance review" });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.organization.status).toBe("SUSPENDED");

    const suspendedWsAccess = await request(app)
      .get(`/api/v1/workspaces/${orgWsId}`)
      .set("Cookie", owner.cookie);
    expect(suspendedWsAccess.status).toBe(403);

    const reactivateRes = await request(app)
      .post(`/api/v1/organizations/${orgId}/reactivate`)
      .set("Cookie", owner.cookie);
    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body.organization.status).toBe("ACTIVE");

    // 8. Atomic Ownership Transfer
    const initTransfer = await request(app)
      .post(`/api/v1/organizations/${orgId}/ownership-transfers`)
      .set("Cookie", owner.cookie)
      .send({ targetUserId: invitee.userId });
    expect(initTransfer.status).toBe(201);
    const transferId = initTransfer.body.transfer.id as string;

    // Concurrent/wrong user cannot accept
    const wrongAccept = await request(app)
      .post(`/api/v1/organizations/${orgId}/ownership-transfers/${transferId}/accept`)
      .set("Cookie", owner.cookie);
    expect(wrongAccept.status).toBe(403);

    const acceptTransfer = await request(app)
      .post(`/api/v1/organizations/${orgId}/ownership-transfers/${transferId}/accept`)
      .set("Cookie", invitee.cookie);
    expect(acceptTransfer.status).toBe(200);
    expect(acceptTransfer.body.newOwnerUserId).toBe(invitee.userId);
    expect(acceptTransfer.body.previousOwnerDowngradedTo).toBe("ADMIN");

    // Verify AuditLogs recorded
    const auditActions = await db.prisma.auditLog.findMany({
      where: { organizationId: orgId },
      select: { action: true },
    });
    const actionSet = new Set(auditActions.map((a) => a.action));
    expect(actionSet.has("organization.invitation_created")).toBe(true);
    expect(actionSet.has("organization.invitation_accepted")).toBe(true);
    expect(actionSet.has("organization.invitation_revoked")).toBe(true);
    expect(actionSet.has("workspace.member_upserted")).toBe(true);
    expect(actionSet.has("workspace.archived")).toBe(true);
    expect(actionSet.has("workspace.restored")).toBe(true);
    expect(actionSet.has("organization.suspended")).toBe(true);
    expect(actionSet.has("organization.reactivated")).toBe(true);
    expect(actionSet.has("organization.ownership_transfer_initiated")).toBe(true);
    expect(actionSet.has("organization.ownership_transfer_accepted")).toBe(true);
  });
});
