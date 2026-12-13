import type { WorkspaceAccessContext, OrganizationAccessContext } from "../rbac/policy.js";

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly sessionId: string;
  readonly email: string;
  readonly displayName: string;
}

declare global {
  namespace Express {
    interface Request {
      correlationId: string;
      principal?: AuthenticatedPrincipal;
      workspaceAccess?: WorkspaceAccessContext;
      organizationAccess?: OrganizationAccessContext;
    }
  }
}

export {};
