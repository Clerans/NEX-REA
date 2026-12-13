import type { AppLogger } from "@nexvision/observability";
import type { ModelRegistry, ModelRouter, OrganizationModelPolicy, RoutingCandidate, RoutingRequest } from "@nexvision/routing";
import { appError, EnvelopeVault, type DnsResolver } from "@nexvision/shared";
import {
  compileBoundedJsonSchema,
  createBuiltinTools,
  evaluateToolPermission,
  ToolRegistry,
  type BuiltinToolPorts,
  type OrganizationToolRule,
  type ToolDefinition,
  type ToolPolicyDecision,
  type UserToolRule,
  type WorkspaceToolRule,
} from "@nexvision/tools";
import { McpHostManager, type McpServerConfig } from "@nexvision/mcp";
import {
  AgentOrchestrator,
  type AgentBudgetConfig,
  type AgentEventPublisher,
  type AgentPolicyResolverResult,
  DEFAULT_AGENT_BUDGET_CONFIG,
} from "@nexvision/agents";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { AppConfig } from "../config/env.js";
import { resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { ProviderVaultService } from "../vault/providerVaultService.js";
import type { HybridRetrievalService } from "../knowledge/hybridRetrievalService.js";
import { PrismaAgentPersistence } from "./prismaAgentPersistence.js";

class InMemoryAgentEventBroker implements AgentEventPublisher {
  private readonly listeners = new Map<
    string,
    Set<{ onEvent: (ev: { sequence: number; eventType: string; payloadJson: unknown }) => void; onDone: () => void }>
  >();

  public async publish(
    runId: string,
    event: { readonly sequence: number; readonly eventType: string; readonly payloadJson: unknown },
  ): Promise<void> {
    const subs = this.listeners.get(runId);
    if (!subs) return;
    for (const sub of subs) {
      sub.onEvent(event);
      if (event.eventType === "run.completed" || event.eventType === "run.failed") {
        sub.onDone();
      }
    }
  }

  public subscribe(
    runId: string,
    onEvent: (ev: { readonly sequence: number; readonly eventType: string; readonly payloadJson: unknown }) => void,
    onDone: () => void,
  ): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    const entry = { onEvent, onDone };
    set.add(entry);
    return () => {
      set?.delete(entry);
      if (set && set.size === 0) this.listeners.delete(runId);
    };
  }
}

export class AgentPlatformService {
  public readonly persistence: PrismaAgentPersistence;
  public readonly builtinRegistry = new ToolRegistry();
  public readonly mcpHost: McpHostManager;
  public readonly orchestrator: AgentOrchestrator;
  public readonly eventBroker = new InMemoryAgentEventBroker();
  private readonly activeAbortControllers = new Map<string, AbortController>();
  private readonly activeExecutions = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly vaultService: ProviderVaultService,
    private readonly envelopeVault: EnvelopeVault,
    private readonly router: ModelRouter,
    private readonly modelRegistry: ModelRegistry,
    private readonly retrievalService: HybridRetrievalService,
    private readonly logger: AppLogger,
    options?: {
      readonly dnsResolver?: DnsResolver;
      readonly testAllowHttpLocalhost?: boolean;
    },
  ) {
    this.persistence = new PrismaAgentPersistence(prisma);

    const ports: BuiltinToolPorts = {
      searchProjectDocuments: async ({ workspaceId, userId, projectId, query, limit }) => {
        const res = await this.retrievalService.searchWorkspaceKnowledge({
          workspaceId,
          userId,
          projectId,
          query,
          limit,
        });
        return {
          citations: res.citations.map((c) => ({
            documentId: c.documentId,
            filename: c.filename,
            chunkIndex: c.chunkIndex,
            pageNumber: c.pageNumber,
            sectionTitle: c.sectionTitle,
            content: c.content,
            score: c.score,
          })),
        };
      },
      getDocumentSections: async ({ userId, documentId, startChunk, limit }) => {
        const doc = await this.prisma.projectDocument.findUnique({ where: { id: documentId } });
        if (!doc) throw appError("NOT_FOUND", "Document not found.", 404);
        if (doc.projectId) {
          await resolveProjectAccess(this.prisma, userId, doc.projectId);
        } else {
          await resolveWorkspaceAccess(this.prisma, userId, doc.workspaceId);
        }
        const chunks = await this.prisma.projectDocumentChunk.findMany({
          where: { documentId, chunkIndex: { gte: startChunk } },
          orderBy: { chunkIndex: "asc" },
          take: limit,
        });
        return {
          documentId: doc.id,
          filename: doc.filename,
          sections: chunks.map((c) => ({
            chunkIndex: c.chunkIndex,
            pageNumber: c.pageNumber,
            sectionTitle: c.sectionTitle,
            content: c.content,
          })),
        };
      },
      searchProjectMemory: async ({ workspaceId, userId, projectId, query, limit }) => {
        const access = await resolveProjectAccess(this.prisma, userId, projectId);
        if (access.project.workspaceId !== workspaceId) {
          throw appError("FORBIDDEN", "Cross-workspace project memory denied.", 403);
        }
        const now = new Date();
        const rows = await this.prisma.projectMemory.findMany({
          where: {
            projectId,
            workspaceId,
            status: "APPROVED",
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            AND: [
              {
                OR: [
                  { title: { contains: query, mode: "insensitive" } },
                  { content: { contains: query, mode: "insensitive" } },
                ],
              },
            ],
          },
          take: limit,
          orderBy: { updatedAt: "desc" },
        });
        return {
          memories: rows.map((m) => ({
            id: m.id,
            title: m.title,
            memoryType: m.memoryType,
            content: m.content,
            sourceRef: m.sourceRef,
          })),
        };
      },
      getProjectInstructions: async ({ workspaceId, userId, projectId }) => {
        const access = await resolveProjectAccess(this.prisma, userId, projectId);
        if (access.project.workspaceId !== workspaceId) {
          throw appError("FORBIDDEN", "Cross-workspace project instructions denied.", 403);
        }
        return {
          projectId: access.project.id,
          name: access.project.name,
          instructions: access.project.instructions,
        };
      },
      getConversationContext: async ({ workspaceId, userId, conversationId, limit }) => {
        await resolveWorkspaceAccess(this.prisma, userId, workspaceId);
        const conv = await this.prisma.conversation.findFirst({
          where: { id: conversationId, workspaceId },
        });
        if (!conv) throw appError("NOT_FOUND", "Conversation not found in workspace.", 404);
        const messages = await this.prisma.message.findMany({
          where: { conversationId: conv.id },
          orderBy: { sequenceNumber: "desc" },
          take: limit,
        });
        return {
          conversationId: conv.id,
          title: conv.title,
          messages: messages.reverse().map((m) => ({
            role: m.role,
            content: m.textContent,
            createdAt: m.createdAt.toISOString(),
          })),
        };
      },
      summarizeConversation: async ({ workspaceId, userId, conversationId, maxMessages }) => {
        await resolveWorkspaceAccess(this.prisma, userId, workspaceId);
        const conv = await this.prisma.conversation.findFirst({
          where: { id: conversationId, workspaceId },
        });
        if (!conv) throw appError("NOT_FOUND", "Conversation not found in workspace.", 404);
        const messages = await this.prisma.message.findMany({
          where: { conversationId: conv.id },
          orderBy: { sequenceNumber: "asc" },
          take: maxMessages,
        });
        const digest = messages
          .map((m) => `[${m.role}] ${m.textContent.slice(0, 200)}`)
          .join("\n");
        return {
          conversationId: conv.id,
          title: conv.title,
          messageCount: messages.length,
          digest: digest || "Conversation has no messages yet.",
        };
      },
      readWorkspaceInfo: async ({ workspaceId, userId }) => {
        await resolveWorkspaceAccess(this.prisma, userId, workspaceId);
        const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
        return {
          id: ws.id,
          name: ws.name,
          type: ws.type,
          organizationId: ws.organizationId,
        };
      },
      getProjectMetadata: async ({ workspaceId, userId, projectId }) => {
        const access = await resolveProjectAccess(this.prisma, userId, projectId);
        if (access.project.workspaceId !== workspaceId) {
          throw appError("FORBIDDEN", "Cross-workspace project metadata denied.", 403);
        }
        const [docCount, memCount] = await Promise.all([
          this.prisma.projectDocument.count({ where: { projectId } }),
          this.prisma.projectMemory.count({ where: { projectId, status: "APPROVED" } }),
        ]);
        return {
          id: access.project.id,
          name: access.project.name,
          description: access.project.description,
          documentCount: docCount,
          memoryCount: memCount,
        };
      },
    };

    this.builtinRegistry.registerMany(createBuiltinTools(ports));

    this.mcpHost = new McpHostManager(
      {
        allowLocalUrls: options?.testAllowHttpLocalhost ? true : config.allowLocalProviderUrls,
        enableStdio: config.enableStdioMcp,
        allowedStdioCommands: config.allowedStdioCommands,
        ...(config.allowedMcpHttpHosts.length > 0 ? { allowedHttpHosts: config.allowedMcpHttpHosts } : {}),
        ...(options?.dnsResolver ? { dnsResolver: options.dnsResolver } : {}),
      },
      logger,
    );

    this.orchestrator = new AgentOrchestrator(
      this.persistence,
      router,
      modelRegistry,
      this.eventBroker,
      logger,
    );
  }

  public async storeMcpServerCredential(params: {
    readonly serverId: string;
    readonly workspaceId: string;
    readonly authType: string;
    readonly secretValue: string;
  }): Promise<string> {
    const encrypted = await this.envelopeVault.encrypt(params.secretValue, {
      workspaceId: params.workspaceId,
      providerId: `mcp:${params.serverId}`,
    });

    await this.prisma.mcpServerCredential.upsert({
      where: { serverId_authType: { serverId: params.serverId, authType: params.authType } },
      update: {
        kmsProvider: encrypted.kmsProvider,
        kmsKeyId: encrypted.kmsKeyId,
        keyVersion: encrypted.keyVersion,
        encryptedDek: encrypted.encryptedDek,
        dekIv: encrypted.dekIv,
        dekAuthTag: encrypted.dekAuthTag,
        encryptedSecret: encrypted.encryptedSecret,
        secretIv: encrypted.secretIv,
        secretAuthTag: encrypted.secretAuthTag,
        keyMask: encrypted.keyMask,
      },
      create: {
        serverId: params.serverId,
        workspaceId: params.workspaceId,
        authType: params.authType,
        kmsProvider: encrypted.kmsProvider,
        kmsKeyId: encrypted.kmsKeyId,
        keyVersion: encrypted.keyVersion,
        encryptedDek: encrypted.encryptedDek,
        dekIv: encrypted.dekIv,
        dekAuthTag: encrypted.dekAuthTag,
        encryptedSecret: encrypted.encryptedSecret,
        secretIv: encrypted.secretIv,
        secretAuthTag: encrypted.secretAuthTag,
        keyMask: encrypted.keyMask,
      },
    });
    return encrypted.keyMask;
  }

  public async buildMcpServerConfig(serverId: string, workspaceId: string): Promise<McpServerConfig> {
    const row = await this.prisma.mcpServer.findUnique({
      where: { id: serverId },
      include: { credentials: true },
    });
    if (!row || row.workspaceId !== workspaceId) {
      throw appError("NOT_FOUND", "MCP server not found in workspace.", 404);
    }

    const authHeaders: Record<string, string> = {};
    for (const cred of row.credentials) {
      const secret = await this.envelopeVault.decrypt(
        {
          kmsProvider: cred.kmsProvider,
          kmsKeyId: cred.kmsKeyId,
          keyVersion: cred.keyVersion,
          encryptedDek: cred.encryptedDek,
          dekIv: cred.dekIv,
          dekAuthTag: cred.dekAuthTag,
          encryptedSecret: cred.encryptedSecret,
          secretIv: cred.secretIv,
          secretAuthTag: cred.secretAuthTag,
          keyMask: cred.keyMask,
        },
        { workspaceId: row.workspaceId, providerId: `mcp:${row.id}` },
      );
      if (cred.authType === "BEARER") {
        authHeaders.Authorization = `Bearer ${secret}`;
      } else {
        authHeaders["X-MCP-Auth"] = secret;
      }
    }

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      organizationId: row.organizationId,
      name: row.name,
      transportType: row.transportType,
      ...(row.endpointUrl ? { endpointUrl: row.endpointUrl } : {}),
      ...(row.command ? { command: row.command } : {}),
      ...(Array.isArray(row.argsJson) ? { args: row.argsJson as string[] } : {}),
      allowLocalhost: row.allowLocalhost,
      enabled: row.enabled,
      ...(Object.keys(authHeaders).length > 0 ? { authHeaders } : {}),
    };
  }

  public async resolveWorkspaceToolsAndPolicies(params: {
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly userId: string;
    readonly projectId: string | null;
    readonly rbacPermissions: ReadonlySet<string>;
  }): Promise<{
    readonly toolsWithDecisions: ReadonlyArray<{ readonly tool: ToolDefinition; readonly decision: ToolPolicyDecision }>;
    readonly policyResolver: AgentPolicyResolverResult;
  }> {
    const [wsPolicies, orgPolicies, userPerms, mcpToolRows] = await Promise.all([
      this.prisma.workspaceToolPolicy.findMany({ where: { workspaceId: params.workspaceId } }),
      params.organizationId
        ? this.prisma.organizationToolPolicy.findMany({ where: { organizationId: params.organizationId } })
        : Promise.resolve([]),
      this.prisma.toolPermission.findMany({
        where: { workspaceId: params.workspaceId, userId: params.userId },
      }),
      this.prisma.mcpToolRegistration.findMany({
        where: { workspaceId: params.workspaceId, isPresent: true, server: { enabled: true } },
      }),
    ]);

    const workspaceRulesByToolId = new Map<string, WorkspaceToolRule>(
      wsPolicies.map((p) => [
        p.toolKey,
        {
          toolId: p.toolKey,
          enabled: p.enabled,
          policyOverride: p.policyOverride,
          ...(p.riskOverride ? { riskOverride: p.riskOverride } : {}),
          ...(p.maxTimeoutMs ? { maxTimeoutMs: p.maxTimeoutMs } : {}),
          policyVersion: p.policyVersion,
        },
      ]),
    );

    const orgRules: OrganizationToolRule[] = orgPolicies.map((o) => ({
      toolKeyPattern: o.toolKeyPattern,
      enabled: o.enabled,
      effect: o.effect,
      ...(o.minRiskLevel ? { minRiskLevel: o.minRiskLevel } : {}),
      policyVersion: o.policyVersion,
    }));

    const userRules: UserToolRule[] = userPerms.map((u) => ({
      toolId: u.toolKey,
      projectId: u.projectId,
      effect: u.effect as "ALLOW" | "ASK" | "DENY",
    }));

    const allDefs: ToolDefinition[] = [...this.builtinRegistry.listAll()];
    for (const mt of mcpToolRows) {
      const schemaJson = (mt.inputSchemaJson ?? { type: "object", properties: {} }) as ToolDefinition["inputJsonSchema"];
      allDefs.push({
        id: mt.normalizedToolKey,
        name: mt.externalName,
        description: mt.description,
        version: "1.0.0",
        category: "external_integrations",
        source: "MCP",
        mcpServerId: mt.serverId,
        workspaceId: mt.workspaceId,
        riskLevel: mt.assignedRiskLevel,
        executionMode: "MCP",
        permissionPolicy: "DENY",
        timeoutMs: 15_000,
        enabled: true,
        inputSchema: compileBoundedJsonSchema(schemaJson),
        outputSchema: { safeParse: (d: unknown) => ({ success: true, data: d }) } as unknown as ToolDefinition["outputSchema"],
        inputJsonSchema: schemaJson,
        expectedImpact: `Invokes MCP tool '${mt.externalName}'`,
      });
    }

    const toolsWithDecisions: Array<{ tool: ToolDefinition; decision: ToolPolicyDecision }> = [];
    const authorizedTools: Array<{ tool: ToolDefinition; decision: ToolPolicyDecision }> = [];

    for (const def of allDefs) {
      const decision = evaluateToolPermission({
        tool: def,
        userId: params.userId,
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        projectId: params.projectId,
        rbacPermissions: params.rbacPermissions,
        orgRules,
        ...(workspaceRulesByToolId.get(def.id) ? { workspaceRule: workspaceRulesByToolId.get(def.id)! } : {}),
        workspaceHasAllowlist: false,
        userRules,
      });
      toolsWithDecisions.push({ tool: def, decision });
      if (decision.decision !== "DENY") {
        authorizedTools.push({ tool: def, decision });
      }
    }

    const policyResolver: AgentPolicyResolverResult = {
      authorizedTools,
      orgRules,
      workspaceRulesByToolId,
      workspaceHasAllowlist: false,
      userRules,
      executeToolFn: async (toolDef, validatedArgs, execCtx) => {
        if (toolDef.source === "BUILTIN") {
          const entry = this.builtinRegistry.get(toolDef.id);
          if (!entry) throw appError("NOT_FOUND", `Built-in tool '${toolDef.id}' not found.`, 404);
          return entry.handler(validatedArgs, execCtx);
        }
        if (!toolDef.mcpServerId) {
          throw appError("INTERNAL_ERROR", "MCP tool missing server reference.", 500);
        }
        const serverCfg = await this.buildMcpServerConfig(toolDef.mcpServerId, execCtx.workspaceId);
        const invoked = await this.mcpHost.invokeTool({
          server: serverCfg,
          toolName: toolDef.name,
          args: (validatedArgs ?? {}) as Record<string, unknown>,
          ...(execCtx.signal ? { signal: execCtx.signal } : {}),
        });
        if (invoked.isError) {
          throw appError("MCP_ERROR", invoked.sanitizedText, 502);
        }
        return invoked.rawResult;
      },
    };

    return { toolsWithDecisions, policyResolver };
  }

  public async dispatchAgentExecution(params: {
    readonly runId: string;
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly userId: string;
    readonly projectId: string | null;
    readonly rbacPermissions: ReadonlySet<string>;
    readonly routingInput: {
      readonly mode: "manual" | "auto";
      readonly provider?: "openai" | "anthropic" | "gemini" | "openrouter" | "ollama";
      readonly modelId?: string;
      readonly credentialId?: string;
    };
    readonly correlationId: string;
  }): Promise<void> {
    const creds = await this.prisma.providerCredential.findMany({
      where: { workspaceId: params.workspaceId, isEnabled: true },
      include: { provider: { select: { slug: true } } },
    });

    const availableCredentials: RoutingCandidate[] = [];
    for (const c of creds) {
      const models = this.modelRegistry.listAll().filter((m) => m.provider === c.provider.slug && m.available);
      for (const m of models) {
        availableCredentials.push({
          provider: m.provider,
          modelId: m.modelId,
          credentialId: c.id,
        });
      }
      if (params.routingInput.modelId && c.provider.slug === params.routingInput.provider) {
        if (!availableCredentials.some((x) => x.modelId === params.routingInput.modelId && x.credentialId === c.id)) {
          availableCredentials.push({
            provider: c.provider.slug as RoutingCandidate["provider"],
            modelId: params.routingInput.modelId,
            credentialId: c.id,
          });
        }
      }
    }

    let orgPolicy: OrganizationModelPolicy | undefined;
    const pref = await this.prisma.modelPreference.findFirst({
      where: { workspaceId: params.workspaceId },
    });
    if (pref?.orgPolicyJson) {
      orgPolicy = pref.orgPolicyJson as OrganizationModelPolicy;
    }

    const primaryCred =
      params.routingInput.provider && params.routingInput.modelId
        ? availableCredentials.find(
            (c) =>
              c.provider === params.routingInput.provider &&
              c.modelId === params.routingInput.modelId &&
              (!params.routingInput.credentialId || c.credentialId === params.routingInput.credentialId),
          )
        : undefined;

    const routing: RoutingRequest = {
      mode: params.routingInput.mode,
      ...(primaryCred ? { primary: primaryCred } : {}),
      availableCredentials,
      requirements: { tools: true },
      ...(orgPolicy ? { organizationPolicy: orgPolicy } : {}),
    };

    // Fail before returning 202 if no routing candidate or credentials are available
    await this.router.selectCandidates(routing);

    const controller = new AbortController();
    this.activeAbortControllers.set(params.runId, controller);

    const work = this.orchestrator
      .executeRun({
        runId: params.runId,
        rbacPermissions: params.rbacPermissions,
        routing,
        resolveCredentials: async (candidate) => {
          const decrypted = await this.vaultService.decryptCredentialForDispatch(
            params.workspaceId,
            candidate.credentialId,
          );
          return {
            provider: candidate.provider,
            apiKey: decrypted.apiKey,
            baseUrl: decrypted.baseUrl ?? "",
          };
        },
        resolveToolContext: async () => {
          const resolved = await this.resolveWorkspaceToolsAndPolicies({
            workspaceId: params.workspaceId,
            organizationId: params.organizationId,
            userId: params.userId,
            projectId: params.projectId,
            rbacPermissions: params.rbacPermissions,
          });
          return resolved.policyResolver;
        },
        correlationId: params.correlationId,
        signal: controller.signal,
      })
      .catch((err) => {
        this.logger.error({ err, runId: params.runId }, "agent_run_background_failed");
      })
      .finally(() => {
        this.activeAbortControllers.delete(params.runId);
      });

    this.activeExecutions.add(work);
    void work.finally(() => this.activeExecutions.delete(work));
  }

  public async cancelRun(runId: string): Promise<boolean> {
    const ctrl = this.activeAbortControllers.get(runId);
    if (ctrl) {
      ctrl.abort();
      return true;
    }
    return false;
  }

  public getDefaultBudget(overrides?: Partial<AgentBudgetConfig>): AgentBudgetConfig {
    return {
      ...DEFAULT_AGENT_BUDGET_CONFIG,
      maxSteps: overrides?.maxSteps ?? this.config.agentDefaultMaxSteps,
      maxToolCalls: overrides?.maxToolCalls ?? this.config.agentDefaultMaxToolCalls,
      maxRuntimeMs: overrides?.maxRuntimeMs ?? this.config.agentDefaultMaxRuntimeMs,
      maxConcurrentRuns: this.config.agentMaxConcurrentRuns,
      ...(overrides?.maxModelCalls !== undefined ? { maxModelCalls: overrides.maxModelCalls } : {}),
      ...(overrides?.maxInputTokens !== undefined ? { maxInputTokens: overrides.maxInputTokens } : {}),
      ...(overrides?.maxOutputTokens !== undefined ? { maxOutputTokens: overrides.maxOutputTokens } : {}),
      ...(overrides?.maxCostPicoUsd !== undefined ? { maxCostPicoUsd: overrides.maxCostPicoUsd } : {}),
    };
  }

  public async close(): Promise<void> {
    for (const ctrl of this.activeAbortControllers.values()) {
      ctrl.abort();
    }
    await Promise.allSettled([...this.activeExecutions]);
    await this.mcpHost.closeAll();
  }
}
