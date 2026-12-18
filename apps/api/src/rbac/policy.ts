import { appError } from "@nexvision/shared";
import type { PrismaClient, WorkspaceType } from "../generated/prisma/client.js";
import type { PermissionKey } from "../db/seed.js";

const PERSONAL_OWNER_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  "workspace:read",
  "workspace:manage",
  "provider:read",
  "provider:write",
  "provider:delete",
  "audit:read",
  "conversation:read",
  "conversation:write",
  "usage:read",
  "project:read",
  "project:write",
  "project:delete",
  "artifact:read",
  "artifact:write",
  "tool:read",
  "tool:execute",
  "tool:manage",
  "mcp:read",
  "mcp:manage",
  "agent:read",
  "agent:run",
  "approval:decide",
  "profile:read",
  "profile:manage",
  "research:run",
  "coding:run",
  "coding:approve",
  "workflow:read",
  "workflow:manage",
  "workflow:run",
  "schedule:read",
  "schedule:manage",
]);

export interface WorkspaceAccessContext {
  readonly workspaceId: string;
  readonly workspaceType: WorkspaceType;
  readonly organizationId: string | null;
  readonly roleKey: string;
  readonly permissions: ReadonlySet<PermissionKey>;
}

export interface OrganizationAccessContext {
  readonly organizationId: string;
  readonly roleKey: string;
  readonly permissions: ReadonlySet<PermissionKey>;
}

export const resolveWorkspaceAccess = async (
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<WorkspaceAccessContext> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
  });

  if (!workspace) {
    throw appError("NOT_FOUND", "Workspace not found.", 404);
  }

  if (workspace.type === "PERSONAL") {
    if (workspace.ownerUserId !== userId) {
      throw appError("FORBIDDEN", "You do not have access to this personal workspace.", 403);
    }
    return {
      workspaceId: workspace.id,
      workspaceType: workspace.type,
      organizationId: null,
      roleKey: "OWNER",
      permissions: PERSONAL_OWNER_PERMISSIONS,
    };
  }

  if (!workspace.organizationId) {
    throw appError("FORBIDDEN", "Workspace tenancy configuration is invalid.", 403);
  }

  const membership = await prisma.organizationMembership.findUnique({
    where: {
      organizationId_userId: {
        organizationId: workspace.organizationId,
        userId,
      },
    },
    include: {
      role: {
        include: {
          rolePermissions: {
            include: { permission: true },
          },
        },
      },
    },
  });

  if (!membership || membership.status !== "ACTIVE") {
    throw appError("FORBIDDEN", "You do not have access to this organization workspace.", 403);
  }

  const permissions = new Set<PermissionKey>(
    membership.role.rolePermissions.map((rp) => rp.permission.key as PermissionKey),
  );

  return {
    workspaceId: workspace.id,
    workspaceType: workspace.type,
    organizationId: workspace.organizationId,
    roleKey: membership.role.key,
    permissions,
  };
};

export const resolveOrganizationAccess = async (
  prisma: PrismaClient,
  userId: string,
  organizationId: string,
): Promise<OrganizationAccessContext> => {
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) {
    throw appError("NOT_FOUND", "Organization not found.", 404);
  }

  const membership = await prisma.organizationMembership.findUnique({
    where: {
      organizationId_userId: {
        organizationId,
        userId,
      },
    },
    include: {
      role: {
        include: {
          rolePermissions: {
            include: { permission: true },
          },
        },
      },
    },
  });

  if (!membership || membership.status !== "ACTIVE") {
    throw appError("FORBIDDEN", "You are not an active member of this organization.", 403);
  }

  const permissions = new Set<PermissionKey>(
    membership.role.rolePermissions.map((rp) => rp.permission.key as PermissionKey),
  );

  return {
    organizationId,
    roleKey: membership.role.key,
    permissions,
  };
};

export const assertPermission = (
  permissions: ReadonlySet<PermissionKey>,
  required: PermissionKey,
): void => {
  if (!permissions.has(required)) {
    throw appError("FORBIDDEN", `Missing required permission: ${required}.`, 403);
  }
};

export type ProjectPermissionLevel = "read" | "write" | "delete";

export const resolveProjectAccess = async (
  prisma: PrismaClient,
  userId: string,
  projectId: string,
): Promise<{
  readonly workspaceAccess: WorkspaceAccessContext;
  readonly project: {
    readonly id: string;
    readonly workspaceId: string;
    readonly createdById: string;
    readonly name: string;
    readonly description: string | null;
    readonly instructions: string | null;
    readonly preferredProvider: string | null;
    readonly preferredModel: string | null;
    readonly isArchived: boolean;
  };
  readonly canRead: boolean;
  readonly canWrite: boolean;
  readonly canDelete: boolean;
}> => {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) {
    throw appError("NOT_FOUND", "Project not found.", 404);
  }
  const workspaceAccess = await resolveWorkspaceAccess(prisma, userId, project.workspaceId);
  assertPermission(workspaceAccess.permissions, "project:read");

  // Workspace OWNER / ADMIN or Personal workspace owner retain full rights
  if (
    workspaceAccess.workspaceType === "PERSONAL" ||
    workspaceAccess.roleKey === "OWNER" ||
    workspaceAccess.roleKey === "ADMIN"
  ) {
    return {
      workspaceAccess,
      project,
      canRead: true,
      canWrite: workspaceAccess.permissions.has("project:write"),
      canDelete: workspaceAccess.permissions.has("project:delete") || project.createdById === userId,
    };
  }

  // Workspace VIEWER is always read-only
  if (!workspaceAccess.permissions.has("project:write")) {
    return { workspaceAccess, project, canRead: true, canWrite: false, canDelete: false };
  }

  // Check explicit ProjectMember role if project has access entries configured
  const [memberCount, memberRow] = await Promise.all([
    prisma.projectMember.count({ where: { projectId: project.id } }),
    prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
    }),
  ]);

  if (memberCount > 0 && project.createdById !== userId) {
    if (!memberRow) {
      throw appError("FORBIDDEN", "You do not have membership access to this restricted project.", 403);
    }
    return {
      workspaceAccess,
      project,
      canRead: true,
      canWrite: memberRow.role === "OWNER" || memberRow.role === "EDITOR",
      canDelete: memberRow.role === "OWNER",
    };
  }

  return {
    workspaceAccess,
    project,
    canRead: true,
    canWrite: true,
    canDelete: project.createdById === userId || workspaceAccess.permissions.has("project:delete"),
  };
};
