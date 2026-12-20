import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appError } from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import type { PrismaClient, WorkspaceRole } from "../generated/prisma/client.js";
import { assertPermission, resolveOrganizationAccess, resolveWorkspaceAccess } from "../rbac/policy.js";

export type InvitableOrgRoleKey = "ADMIN" | "BILLING_ADMIN" | "MEMBER";

export interface InvitationNotificationPort {
  notifyInvitationCreated(params: {
    readonly organizationId: string;
    readonly organizationName: string;
    readonly email: string;
    readonly roleKey: string;
    readonly expiresAt: Date;
  }): Promise<void>;
}

export const createNoopInvitationNotifier = (logger: AppLogger): InvitationNotificationPort => ({
  async notifyInvitationCreated(params) {
    // Deliberately never log the raw token; email delivery requires a configured SMTP/provider adapter.
    logger.info(
      {
        event: "organization.invitation.notification_deferred",
        organizationId: params.organizationId,
        roleKey: params.roleKey,
        expiresAt: params.expiresAt.toISOString(),
      },
      "Invitation created; no outbound email provider configured",
    );
  },
});

export const generateInvitationToken = (): string => randomBytes(32).toString("base64url");

export const hashInvitationToken = (rawToken: string): string =>
  createHash("sha256").update(rawToken, "utf8").digest("hex");

export const verifyInvitationTokenHash = (rawToken: string, expectedHash: string): boolean => {
  const computed = hashInvitationToken(rawToken);
  const a = Buffer.from(computed, "hex");
  const b = Buffer.from(expectedHash, "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};

export interface AuditContext {
  readonly actorUserId: string;
  readonly correlationId: string;
  readonly ipAddress: string;
}

export class TenancyService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly notifier: InvitationNotificationPort,
  ) {}

  async createInvitation(params: {
    readonly organizationId: string;
    readonly email: string;
    readonly roleKey: InvitableOrgRoleKey;
    readonly expiresInHours?: number;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "org:invitations:manage");

    const normalizedEmail = params.email.trim().toLowerCase();
    const org = await this.prisma.organization.findUnique({ where: { id: params.organizationId } });
    if (!org) throw appError("NOT_FOUND", "Organization not found.", 404);
    if (org.status === "SUSPENDED") {
      throw appError("FORBIDDEN", "Cannot invite members to a suspended organization.", 403);
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });
    if (existingUser) {
      const existingMember = await this.prisma.organizationMembership.findUnique({
        where: {
          organizationId_userId: { organizationId: org.id, userId: existingUser.id },
        },
      });
      if (existingMember) {
        throw appError("CONFLICT", "User is already a member of this organization.", 409);
      }
    }

    const now = new Date();
    // Expire any stale pending invitations for this org+email before checking duplicates
    await this.prisma.organizationInvitation.updateMany({
      where: {
        organizationId: org.id,
        email: normalizedEmail,
        status: "PENDING",
        expiresAt: { lte: now },
      },
      data: { status: "EXPIRED" },
    });

    const activeDuplicate = await this.prisma.organizationInvitation.findFirst({
      where: {
        organizationId: org.id,
        email: normalizedEmail,
        status: "PENDING",
        expiresAt: { gt: now },
      },
    });
    if (activeDuplicate) {
      throw appError("CONFLICT", "An active invitation already exists for this email.", 409);
    }

    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const expiresAt = new Date(now.getTime() + (params.expiresInHours ?? 72) * 3600_000);

    const invitation = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organizationInvitation.create({
        data: {
          organizationId: org.id,
          email: normalizedEmail,
          roleKey: params.roleKey,
          tokenHash,
          status: "PENDING",
          invitedById: params.audit.actorUserId,
          expiresAt,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: org.id,
          actorUserId: params.audit.actorUserId,
          action: "organization.invitation_created",
          resourceType: "organization_invitation",
          resourceId: created.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { email: normalizedEmail, roleKey: params.roleKey },
        },
      });
      return created;
    });

    await this.notifier.notifyInvitationCreated({
      organizationId: org.id,
      organizationName: org.name,
      email: normalizedEmail,
      roleKey: params.roleKey,
      expiresAt,
    });

    return {
      invitation: {
        id: invitation.id,
        organizationId: invitation.organizationId,
        email: invitation.email,
        roleKey: invitation.roleKey,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
        createdAt: invitation.createdAt,
      },
      // Returned once to caller/UI; never stored in plaintext
      rawToken,
    };
  }

  async inspectInvitation(rawToken: string) {
    const tokenHash = hashInvitationToken(rawToken);
    const inv = await this.prisma.organizationInvitation.findUnique({
      where: { tokenHash },
      include: { organization: { select: { id: true, name: true, slug: true, status: true } } },
    });
    if (!inv || !verifyInvitationTokenHash(rawToken, inv.tokenHash)) {
      throw appError("NOT_FOUND", "Invitation not found.", 404);
    }
    if (inv.status === "PENDING" && inv.expiresAt.getTime() <= Date.now()) {
      await this.prisma.organizationInvitation.updateMany({
        where: { id: inv.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      return { ...inv, status: "EXPIRED" as const };
    }
    return {
      id: inv.id,
      organizationId: inv.organizationId,
      organization: inv.organization,
      email: inv.email,
      roleKey: inv.roleKey,
      status: inv.status,
      expiresAt: inv.expiresAt,
      createdAt: inv.createdAt,
    };
  }

  async acceptInvitation(params: {
    readonly rawToken: string;
    readonly userId: string;
    readonly userEmail: string;
    readonly audit: AuditContext;
  }) {
    const tokenHash = hashInvitationToken(params.rawToken);
    const inv = await this.prisma.organizationInvitation.findUnique({
      where: { tokenHash },
      include: { organization: true },
    });
    if (!inv || !verifyInvitationTokenHash(params.rawToken, inv.tokenHash)) {
      throw appError("NOT_FOUND", "Invitation not found.", 404);
    }
    if (inv.organization.status === "SUSPENDED") {
      throw appError("FORBIDDEN", "Cannot accept invitation to a suspended organization.", 403);
    }
    if (inv.status !== "PENDING") {
      throw appError("CONFLICT", `Invitation is already ${inv.status.toLowerCase()}.`, 409);
    }
    if (inv.expiresAt.getTime() <= Date.now()) {
      await this.prisma.organizationInvitation.updateMany({
        where: { id: inv.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      throw appError("CONFLICT", "Invitation has expired.", 409);
    }
    if (params.userEmail.trim().toLowerCase() !== inv.email.toLowerCase()) {
      throw appError("FORBIDDEN", "Invitation email does not match your authenticated account.", 403);
    }

    const role = await this.prisma.role.findFirst({
      where: { key: inv.roleKey, isSystem: true, organizationId: null },
    });
    if (!role) {
      throw appError("INTERNAL_ERROR", `System role '${inv.roleKey}' not found.`, 500);
    }

    const now = new Date();
    const membership = await this.prisma.$transaction(async (tx) => {
      // Atomic single-use claim prevents concurrent double-acceptance
      const claimed = await tx.organizationInvitation.updateMany({
        where: {
          id: inv.id,
          status: "PENDING",
          expiresAt: { gt: now },
        },
        data: {
          status: "ACCEPTED",
          acceptedAt: now,
          acceptedByUserId: params.userId,
        },
      });
      if (claimed.count !== 1) {
        throw appError("CONFLICT", "Invitation has already been claimed or expired.", 409);
      }

      const existing = await tx.organizationMembership.findUnique({
        where: {
          organizationId_userId: { organizationId: inv.organizationId, userId: params.userId },
        },
      });
      if (existing) {
        throw appError("CONFLICT", "User is already a member of this organization.", 409);
      }

      const createdMember = await tx.organizationMembership.create({
        data: {
          organizationId: inv.organizationId,
          userId: params.userId,
          roleId: role.id,
          status: "ACTIVE",
        },
        include: {
          user: { select: { id: true, email: true, displayName: true } },
          role: { select: { id: true, key: true, name: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: inv.organizationId,
          actorUserId: params.userId,
          action: "organization.invitation_accepted",
          resourceType: "organization_invitation",
          resourceId: inv.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { roleKey: inv.roleKey, membershipId: createdMember.id },
        },
      });

      return createdMember;
    });

    return { membership, organizationId: inv.organizationId };
  }

  async revokeInvitation(params: {
    readonly organizationId: string;
    readonly invitationId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "org:invitations:manage");

    const inv = await this.prisma.organizationInvitation.findFirst({
      where: { id: params.invitationId, organizationId: params.organizationId },
    });
    if (!inv) throw appError("NOT_FOUND", "Invitation not found.", 404);
    if (inv.status !== "PENDING") {
      throw appError("CONFLICT", `Cannot revoke invitation in status '${inv.status}'.`, 409);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.organizationInvitation.update({
        where: { id: inv.id },
        data: { status: "REVOKED", revokedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "organization.invitation_revoked",
          resourceType: "organization_invitation",
          resourceId: inv.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
        },
      });
      return row;
    });
    return updated;
  }

  async removeOrganizationMember(params: {
    readonly organizationId: string;
    readonly memberId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "org:members:manage");

    const target = await this.prisma.organizationMembership.findFirst({
      where: { id: params.memberId, organizationId: params.organizationId },
      include: { role: true },
    });
    if (!target) throw appError("NOT_FOUND", "Organization membership not found.", 404);

    if (target.role.key === "OWNER") {
      throw appError(
        "CONFLICT",
        "Cannot remove the organization OWNER. Transfer ownership first.",
        409,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.organizationMembership.delete({ where: { id: target.id } });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "organization.member_removed",
          resourceType: "organization_membership",
          resourceId: target.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { removedUserId: target.userId, roleKey: target.role.key },
        },
      });
    });
  }

  async initiateOwnershipTransfer(params: {
    readonly organizationId: string;
    readonly targetUserId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    assertPermission(access.permissions, "org:ownership:transfer");

    if (params.targetUserId === params.audit.actorUserId) {
      throw appError("VALIDATION_ERROR", "Cannot transfer ownership to yourself.", 400);
    }

    const targetMember = await this.prisma.organizationMembership.findUnique({
      where: {
        organizationId_userId: {
          organizationId: params.organizationId,
          userId: params.targetUserId,
        },
      },
    });
    if (!targetMember || targetMember.status !== "ACTIVE") {
      throw appError("NOT_FOUND", "Target user must be an active member of this organization.", 404);
    }

    const now = new Date();
    const pendingConflict = await this.prisma.ownershipTransferRequest.findFirst({
      where: {
        organizationId: params.organizationId,
        status: "PENDING",
        expiresAt: { gt: now },
      },
    });
    if (pendingConflict) {
      throw appError("CONFLICT", "An ownership transfer is already pending for this organization.", 409);
    }

    const expiresAt = new Date(now.getTime() + 24 * 3600_000);
    return this.prisma.$transaction(async (tx) => {
      const reqRow = await tx.ownershipTransferRequest.create({
        data: {
          organizationId: params.organizationId,
          fromUserId: params.audit.actorUserId,
          toUserId: params.targetUserId,
          status: "PENDING",
          expiresAt,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "organization.ownership_transfer_initiated",
          resourceType: "ownership_transfer_request",
          resourceId: reqRow.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { toUserId: params.targetUserId },
        },
      });
      return reqRow;
    });
  }

  async acceptOwnershipTransfer(params: {
    readonly organizationId: string;
    readonly transferId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveOrganizationAccess(
      this.prisma,
      params.audit.actorUserId,
      params.organizationId,
    );
    if (access.organizationStatus === "SUSPENDED") {
      throw appError("FORBIDDEN", "Cannot transfer ownership while organization is suspended.", 403);
    }

    const transfer = await this.prisma.ownershipTransferRequest.findFirst({
      where: { id: params.transferId, organizationId: params.organizationId },
    });
    if (!transfer) throw appError("NOT_FOUND", "Ownership transfer request not found.", 404);
    if (transfer.toUserId !== params.audit.actorUserId) {
      throw appError("FORBIDDEN", "Only the designated recipient may accept ownership transfer.", 403);
    }
    if (transfer.status !== "PENDING") {
      throw appError("CONFLICT", `Transfer request is already ${transfer.status.toLowerCase()}.`, 409);
    }
    if (transfer.expiresAt.getTime() <= Date.now()) {
      await this.prisma.ownershipTransferRequest.updateMany({
        where: { id: transfer.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      throw appError("CONFLICT", "Ownership transfer request has expired.", 409);
    }

    const [ownerRole, adminRole] = await Promise.all([
      this.prisma.role.findFirstOrThrow({ where: { key: "OWNER", isSystem: true, organizationId: null } }),
      this.prisma.role.findFirstOrThrow({ where: { key: "ADMIN", isSystem: true, organizationId: null } }),
    ]);

    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.ownershipTransferRequest.updateMany({
        where: { id: transfer.id, status: "PENDING", expiresAt: { gt: now } },
        data: { status: "ACCEPTED", acceptedAt: now },
      });
      if (claimed.count !== 1) {
        throw appError("CONFLICT", "Ownership transfer was already processed or expired.", 409);
      }

      const [fromUpdated, toUpdated] = await Promise.all([
        tx.organizationMembership.updateMany({
          where: {
            organizationId: params.organizationId,
            userId: transfer.fromUserId,
            status: "ACTIVE",
            roleId: ownerRole.id,
          },
          data: { roleId: adminRole.id },
        }),
        tx.organizationMembership.updateMany({
          where: {
            organizationId: params.organizationId,
            userId: transfer.toUserId,
            status: "ACTIVE",
          },
          data: { roleId: ownerRole.id },
        }),
      ]);

      if (fromUpdated.count !== 1 || toUpdated.count !== 1) {
        throw appError("CONFLICT", "Active organization memberships changed during transfer.", 409);
      }

      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "organization.ownership_transfer_accepted",
          resourceType: "ownership_transfer_request",
          resourceId: transfer.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { fromUserId: transfer.fromUserId, toUserId: transfer.toUserId },
        },
      });

      return { transferId: transfer.id, newOwnerUserId: transfer.toUserId, previousOwnerDowngradedTo: "ADMIN" };
    });
  }

  async suspendOrganization(params: {
    readonly organizationId: string;
    readonly reason?: string;
    readonly audit: AuditContext;
    readonly platformAuthorized?: boolean;
  }) {
    if (!params.platformAuthorized) {
      const access = await resolveOrganizationAccess(
        this.prisma,
        params.audit.actorUserId,
        params.organizationId,
      );
      assertPermission(access.permissions, "org:suspend");
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.update({
        where: { id: params.organizationId },
        data: {
          status: "SUSPENDED",
          suspendedAt: new Date(),
          suspendedReason: params.reason ?? "Suspended by organization owner",
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "organization.suspended",
          resourceType: "organization",
          resourceId: params.organizationId,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { reason: updated.suspendedReason },
        },
      });
      return updated;
    });
  }

  async reactivateOrganization(params: {
    readonly organizationId: string;
    readonly audit: AuditContext;
    readonly platformAuthorized?: boolean;
  }) {
    if (!params.platformAuthorized) {
      const access = await resolveOrganizationAccess(
        this.prisma,
        params.audit.actorUserId,
        params.organizationId,
        { allowSuspended: true },
      );
      assertPermission(access.permissions, "org:suspend");
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.update({
        where: { id: params.organizationId },
        data: { status: "ACTIVE", suspendedAt: null, suspendedReason: null },
      });
      await tx.auditLog.create({
        data: {
          organizationId: params.organizationId,
          actorUserId: params.audit.actorUserId,
          action: "organization.reactivated",
          resourceType: "organization",
          resourceId: params.organizationId,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
        },
      });
      return updated;
    });
  }

  async upsertWorkspaceMember(params: {
    readonly workspaceId: string;
    readonly targetUserId: string;
    readonly role: WorkspaceRole;
    readonly audit: AuditContext;
  }) {
    const access = await resolveWorkspaceAccess(
      this.prisma,
      params.audit.actorUserId,
      params.workspaceId,
    );
    assertPermission(access.permissions, "workspace:members:manage");

    if (access.workspaceType !== "ORGANIZATION" || !access.organizationId) {
      throw appError("VALIDATION_ERROR", "Workspace members apply only to organization workspaces.", 400);
    }

    const orgMember = await this.prisma.organizationMembership.findUnique({
      where: {
        organizationId_userId: {
          organizationId: access.organizationId,
          userId: params.targetUserId,
        },
      },
    });
    if (!orgMember || orgMember.status !== "ACTIVE") {
      throw appError("FORBIDDEN", "Target user must hold an active membership in this organization.", 403);
    }

    return this.prisma.$transaction(async (tx) => {
      const member = await tx.workspaceMember.upsert({
        where: {
          workspaceId_userId: { workspaceId: params.workspaceId, userId: params.targetUserId },
        },
        update: { role: params.role, organizationMembershipId: orgMember.id },
        create: {
          workspaceId: params.workspaceId,
          organizationMembershipId: orgMember.id,
          userId: params.targetUserId,
          role: params.role,
        },
        include: {
          user: { select: { id: true, email: true, displayName: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: access.organizationId,
          workspaceId: params.workspaceId,
          actorUserId: params.audit.actorUserId,
          action: "workspace.member_upserted",
          resourceType: "workspace_member",
          resourceId: member.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { targetUserId: params.targetUserId, role: params.role },
        },
      });

      return member;
    });
  }

  async removeWorkspaceMember(params: {
    readonly workspaceId: string;
    readonly memberId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveWorkspaceAccess(
      this.prisma,
      params.audit.actorUserId,
      params.workspaceId,
    );
    assertPermission(access.permissions, "workspace:members:manage");

    const target = await this.prisma.workspaceMember.findFirst({
      where: { id: params.memberId, workspaceId: params.workspaceId },
    });
    if (!target) throw appError("NOT_FOUND", "Workspace member not found.", 404);

    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMember.delete({ where: { id: target.id } });
      await tx.auditLog.create({
        data: {
          organizationId: access.organizationId,
          workspaceId: params.workspaceId,
          actorUserId: params.audit.actorUserId,
          action: "workspace.member_removed",
          resourceType: "workspace_member",
          resourceId: target.id,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
          metadataJson: { removedUserId: target.userId },
        },
      });
    });
  }

  async archiveWorkspace(params: {
    readonly workspaceId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveWorkspaceAccess(
      this.prisma,
      params.audit.actorUserId,
      params.workspaceId,
    );
    assertPermission(access.permissions, "workspace:archive");

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.workspace.update({
        where: { id: params.workspaceId },
        data: { status: "ARCHIVED", archivedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          organizationId: access.organizationId,
          workspaceId: params.workspaceId,
          actorUserId: params.audit.actorUserId,
          action: "workspace.archived",
          resourceType: "workspace",
          resourceId: params.workspaceId,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
        },
      });
      return updated;
    });
  }

  async restoreWorkspace(params: {
    readonly workspaceId: string;
    readonly audit: AuditContext;
  }) {
    const access = await resolveWorkspaceAccess(
      this.prisma,
      params.audit.actorUserId,
      params.workspaceId,
    );
    assertPermission(access.permissions, "workspace:archive");

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.workspace.update({
        where: { id: params.workspaceId },
        data: { status: "ACTIVE", archivedAt: null },
      });
      await tx.auditLog.create({
        data: {
          organizationId: access.organizationId,
          workspaceId: params.workspaceId,
          actorUserId: params.audit.actorUserId,
          action: "workspace.restored",
          resourceType: "workspace",
          resourceId: params.workspaceId,
          correlationId: params.audit.correlationId,
          ipAddress: params.audit.ipAddress,
        },
      });
      return updated;
    });
  }
}
