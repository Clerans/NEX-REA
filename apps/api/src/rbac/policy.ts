import { appError } from "@nexvision/shared";
import type { PrismaClient, WorkspaceType } from "../generated/prisma/client.js";
import type { PermissionKey } from "../db/seed.js";

const PERSONAL_OWNER_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  "workspace:read",
  "workspace:manage",
  "workspace:members:manage",
  "workspace:archive",
  "billing:read",
  "billing:manage",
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

export type WorkspaceRoleKey = "OWNER" | "ADMIN" | "EDITOR" | "VIEWER";

export const WORKSPACE_ROLE_PERMISSIONS: Record<WorkspaceRoleKey, ReadonlySet<PermissionKey>> = {
  OWNER: PERSONAL_OWNER_PERMISSIONS,
  ADMIN: new Set<PermissionKey>([
    "workspace:read",
    "workspace:manage",
    "workspace:members:manage",
    "workspace:archive",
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
  ]),
  EDITOR: new Set<PermissionKey>([
    "workspace:read",
    "provider:read",
    "conversation:read",
    "conversation:write",
    "usage:read",
    "project:read",
    "project:write",
    "artifact:read",
    "artifact:write",
    "tool:read",
    "tool:execute",
    "mcp:read",
    "agent:read",
    "agent:run",
    "approval:decide",
    "profile:read",
    "research:run",
    "coding:run",
    "workflow:read",
    "workflow:run",
    "schedule:read",
  ]),
  VIEWER: new Set<PermissionKey>([
    "workspace:read",
    "conversation:read",
    "usage:read",
    "project:read",
    "artifact:read",
    "tool:read",
    "mcp:read",
    "agent:read",
    "profile:read",
    "workflow:read",
    "schedule:read",
  ]),
};

const ARCHIVED_WORKSPACE_ALLOWED: ReadonlySet<PermissionKey> = new Set([
  "workspace:read",
  "workspace:archive",
  "org:read",
  "audit:read",
  "usage:read",
  "conversation:read",
  "project:read",
  "artifact:read",
  "tool:read",
  "mcp:read",
  "agent:read",
  "profile:read",
  "workflow:read",
  "schedule:read",
]);

/** Computes effective workspace permissions by intersecting org role, workspace role, and lifecycle status. */
export const computeEffectiveWorkspacePermissions = (params: {
  readonly orgPermissions: ReadonlySet<PermissionKey>;
  readonly workspaceRole: WorkspaceRoleKey | null;
  readonly isOrgOwner: boolean;
  readonly workspaceStatus: "ACTIVE" | "ARCHIVED";
}): ReadonlySet<PermissionKey> => {
  let effective: Set<PermissionKey>;
  if (params.isOrgOwner || !params.workspaceRole) {
    effective = new Set(params.orgPermissions);
  } else {
    const wsPerms = WORKSPACE_ROLE_PERMISSIONS[params.workspaceRole];
    effective = new Set([...params.orgPermissions].filter((p) => wsPerms.has(p)));
  }

  if (params.workspaceStatus === "ARCHIVED") {
    return new Set([...effective].filter((p) => ARCHIVED_WORKSPACE_ALLOWED.has(p)));
  }
  return effective;
};

export interface WorkspaceAccessContext {
  readonly workspaceId: string;
  readonly workspaceType: WorkspaceType;
  readonly workspaceStatus: "ACTIVE" | "ARCHIVED";
  readonly organizationId: string | null;
  readonly roleKey: string;
  readonly workspaceRole: WorkspaceRoleKey | null;
  readonly permissions: ReadonlySet<PermissionKey>;
}

export interface OrganizationAccessContext {
  readonly organizationId: string;
  readonly organizationStatus: "ACTIVE" | "SUSPENDED";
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
    include: {
      organization: { select: { id: true, status: true } },
    },
  });

  if (!workspace) {
    throw appError("NOT_FOUND", "Workspace not found.", 404);
  }

  if (workspace.type === "PERSONAL") {
    if (workspace.ownerUserId !== userId) {
      throw appError("FORBIDDEN", "You do not have access to this personal workspace.", 403);
    }
    const permissions =
      workspace.status === "ARCHIVED"
        ? new Set([...PERSONAL_OWNER_PERMISSIONS].filter((p) => ARCHIVED_WORKSPACE_ALLOWED.has(p)))
        : PERSONAL_OWNER_PERMISSIONS;
    return {
      workspaceId: workspace.id,
      workspaceType: workspace.type,
      workspaceStatus: workspace.status,
      organizationId: null,
      roleKey: "OWNER",
      workspaceRole: "OWNER",
      permissions,
    };
  }

  if (!workspace.organizationId || !workspace.organization) {
    throw appError("FORBIDDEN", "Workspace tenancy configuration is invalid.", 403);
  }

  if (workspace.organization.status === "SUSPENDED") {
    throw appError("FORBIDDEN", "Organization is currently suspended.", 403);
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

  const orgPermissions = new Set<PermissionKey>(
    membership.role.rolePermissions.map((rp) => rp.permission.key as PermissionKey),
  );

  const [wsMemberCount, wsMember] = await Promise.all([
    prisma.workspaceMember.count({ where: { workspaceId: workspace.id } }),
    prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: workspace.id, userId } },
    }),
  ]);

  const isOrgOwner = membership.role.key === "OWNER";
  if (wsMemberCount > 0 && !wsMember && !isOrgOwner) {
    throw appError("FORBIDDEN", "You do not have membership access to this workspace.", 403);
  }

  const effectivePermissions = computeEffectiveWorkspacePermissions({
    orgPermissions,
    workspaceRole: (wsMember?.role as WorkspaceRoleKey | undefined) ?? null,
    isOrgOwner,
    workspaceStatus: workspace.status,
  });

  return {
    workspaceId: workspace.id,
    workspaceType: workspace.type,
    workspaceStatus: workspace.status,
    organizationId: workspace.organizationId,
    roleKey: membership.role.key,
    workspaceRole: (wsMember?.role as WorkspaceRoleKey | undefined) ?? (isOrgOwner ? "OWNER" : null),
    permissions: effectivePermissions,
  };
};

export const resolveOrganizationAccess = async (
  prisma: PrismaClient,
  userId: string,
  organizationId: string,
  options?: { readonly allowSuspended?: boolean },
): Promise<OrganizationAccessContext> => {
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) {
    throw appError("NOT_FOUND", "Organization not found.", 404);
  }

  if (org.status === "SUSPENDED" && !options?.allowSuspended) {
    throw appError("FORBIDDEN", "Organization is currently suspended.", 403);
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
    organizationStatus: org.status,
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
