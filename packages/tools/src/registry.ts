import { appError } from "@nexvision/shared";
import type { RegisteredBuiltinTool } from "./builtins.js";
import { evaluateToolPermission } from "./policy.js";
import type {
  OrganizationToolRule,
  ToolDefinition,
  ToolExecutionContext,
  ToolPolicyDecision,
  UserToolRule,
  WorkspaceToolRule,
} from "./types.js";

export interface RegisteredToolEntry {
  readonly definition: ToolDefinition;
  readonly handler: (args: unknown, ctx: ToolExecutionContext) => Promise<unknown>;
}

export class ToolRegistry {
  private readonly entries = new Map<string, RegisteredToolEntry>();

  public register(entry: RegisteredToolEntry): void {
    if (!entry.definition.id || !entry.definition.name) {
      throw appError("VALIDATION_ERROR", "Tool registration requires valid 'id' and 'name'.", 400);
    }
    this.entries.set(entry.definition.id, entry);
  }

  public registerMany(entries: readonly RegisteredBuiltinTool[]): void {
    for (const e of entries) {
      this.register(e);
    }
  }

  public unregisterByServer(mcpServerId: string): void {
    for (const [id, entry] of this.entries.entries()) {
      if (entry.definition.mcpServerId === mcpServerId) {
        this.entries.delete(id);
      }
    }
  }

  public get(toolId: string): RegisteredToolEntry | undefined {
    return this.entries.get(toolId);
  }

  public getByNameForWorkspace(name: string, workspaceId: string): RegisteredToolEntry | undefined {
    for (const entry of this.entries.values()) {
      if (entry.definition.workspaceId && entry.definition.workspaceId !== workspaceId) {
        continue;
      }
      if (entry.definition.name === name || entry.definition.id === name) {
        return entry;
      }
    }
    return undefined;
  }

  public listAll(): readonly ToolDefinition[] {
    return [...this.entries.values()].map((e) => e.definition);
  }

  /** Lists tools authorized (AUTO or ASK) for a caller in a workspace/org context. */
  public listAuthorizedForContext(params: {
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly userId: string;
    readonly projectId: string | null;
    readonly rbacPermissions: ReadonlySet<string>;
    readonly orgRules?: readonly OrganizationToolRule[];
    readonly workspaceRulesByToolId?: ReadonlyMap<string, WorkspaceToolRule>;
    readonly workspaceHasAllowlist?: boolean;
    readonly userRules?: readonly UserToolRule[];
  }): ReadonlyArray<{ readonly tool: ToolDefinition; readonly decision: ToolPolicyDecision }> {
    const allowed: Array<{ readonly tool: ToolDefinition; readonly decision: ToolPolicyDecision }> = [];

    for (const { definition } of this.entries.values()) {
      if (definition.workspaceId && definition.workspaceId !== params.workspaceId) continue;
      const decision = evaluateToolPermission({
        tool: definition,
        userId: params.userId,
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        projectId: params.projectId,
        rbacPermissions: params.rbacPermissions,
        ...(params.orgRules ? { orgRules: params.orgRules } : {}),
        ...(params.workspaceRulesByToolId?.get(definition.id)
          ? { workspaceRule: params.workspaceRulesByToolId.get(definition.id)! }
          : {}),
        ...(params.workspaceHasAllowlist !== undefined
          ? { workspaceHasAllowlist: params.workspaceHasAllowlist }
          : {}),
        ...(params.userRules ? { userRules: params.userRules } : {}),
      });
      if (decision.decision !== "DENY") {
        allowed.push({ tool: definition, decision });
      }
    }

    return allowed;
  }
}
