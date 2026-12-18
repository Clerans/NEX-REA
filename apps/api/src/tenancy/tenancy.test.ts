import { describe, expect, it } from "vitest";
import { computeEffectiveWorkspacePermissions } from "../rbac/policy.js";
import { SYSTEM_ROLE_PERMISSIONS } from "../db/seed.js";
import {
  generateInvitationToken,
  hashInvitationToken,
  verifyInvitationTokenHash,
} from "./tenancyService.js";

describe("Stage 1 Enterprise Multi-Tenancy Unit Tests", () => {
  it("generates CSPRNG invitation tokens, hashes with SHA-256, and verifies constant-time", () => {
    const token = generateInvitationToken();
    const hash = hashInvitationToken(token);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toBe(token);
    expect(verifyInvitationTokenHash(token, hash)).toBe(true);
    expect(verifyInvitationTokenHash(`${token}x`, hash)).toBe(false);
  });

  it("enforces BILLING_ADMIN separation from membership/security/AI writes", () => {
    const billingPerms = new Set(SYSTEM_ROLE_PERMISSIONS.BILLING_ADMIN);
    expect(billingPerms.has("billing:read")).toBe(true);
    expect(billingPerms.has("billing:manage")).toBe(true);
    expect(billingPerms.has("org:members:manage")).toBe(false);
    expect(billingPerms.has("org:ownership:transfer")).toBe(false);
    expect(billingPerms.has("org:suspend")).toBe(false);
    expect(billingPerms.has("conversation:write")).toBe(false);
    expect(billingPerms.has("agent:run")).toBe(false);
  });

  it("computes effective workspace permissions as intersection and strips writes when ARCHIVED", () => {
    const memberOrgPerms = new Set(SYSTEM_ROLE_PERMISSIONS.MEMBER);

    // Org MEMBER + Workspace VIEWER -> read-only
    const viewerEffective = computeEffectiveWorkspacePermissions({
      orgPermissions: memberOrgPerms,
      workspaceRole: "VIEWER",
      isOrgOwner: false,
      workspaceStatus: "ACTIVE",
    });
    expect(viewerEffective.has("conversation:read")).toBe(true);
    expect(viewerEffective.has("conversation:write")).toBe(false);
    expect(viewerEffective.has("agent:run")).toBe(false);

    // Org MEMBER + Workspace ADMIN -> cannot escalate above Org MEMBER
    const adminEffective = computeEffectiveWorkspacePermissions({
      orgPermissions: memberOrgPerms,
      workspaceRole: "ADMIN",
      isOrgOwner: false,
      workspaceStatus: "ACTIVE",
    });
    expect(adminEffective.has("workspace:manage")).toBe(false);
    expect(adminEffective.has("conversation:write")).toBe(true);

    // Archived workspace strips all writes/runs even for Org OWNER
    const ownerOrgPerms = new Set(SYSTEM_ROLE_PERMISSIONS.OWNER);
    const archivedEffective = computeEffectiveWorkspacePermissions({
      orgPermissions: ownerOrgPerms,
      workspaceRole: "OWNER",
      isOrgOwner: true,
      workspaceStatus: "ARCHIVED",
    });
    expect(archivedEffective.has("workspace:read")).toBe(true);
    expect(archivedEffective.has("workspace:archive")).toBe(true);
    expect(archivedEffective.has("conversation:write")).toBe(false);
    expect(archivedEffective.has("agent:run")).toBe(false);
    expect(archivedEffective.has("workflow:run")).toBe(false);
  });
});
