import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { appError } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { PermissionKey } from "../db/seed.js";
import {
  assertPermission,
  resolveOrganizationAccess,
  resolveWorkspaceAccess,
} from "../rbac/policy.js";

const workspaceParamSchema = z.object({
  workspaceId: z.string().uuid(),
});

const organizationParamSchema = z.object({
  orgId: z.string().uuid(),
});

export const requireWorkspacePermission = (prisma: PrismaClient, permission: PermissionKey) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.principal) {
      next(appError("UNAUTHORIZED", "Authentication required.", 401));
      return;
    }
    const { workspaceId } = workspaceParamSchema.parse(req.params);
    const access = await resolveWorkspaceAccess(prisma, req.principal.userId, workspaceId);
    assertPermission(access.permissions, permission);
    req.workspaceAccess = access;
    next();
  };

export const requireOrganizationPermission = (
  prisma: PrismaClient,
  permission: PermissionKey,
  options?: { readonly allowSuspended?: boolean },
) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.principal) {
      next(appError("UNAUTHORIZED", "Authentication required.", 401));
      return;
    }
    const { orgId } = organizationParamSchema.parse(req.params);
    const access = await resolveOrganizationAccess(prisma, req.principal.userId, orgId, options);
    assertPermission(access.permissions, permission);
    req.organizationAccess = access;
    next();
  };
