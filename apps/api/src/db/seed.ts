import { DEFAULT_PLAN_CATALOG } from "@nexvision/billing";
import { DEFAULT_NORMALIZED_CAPABILITIES } from "@nexvision/routing";
import { DEFAULT_PRICING_RECORDS } from "@nexvision/usage";
import { ensurePlatformRbacSeedData } from "../admin/platformRbac.js";
import type { PrismaClient } from "../generated/prisma/client.js";

export const PERMISSIONS = [
  { key: "workspace:read", description: "Read workspace metadata and configuration" },
  { key: "workspace:manage", description: "Update workspace metadata and settings" },
  { key: "provider:read", description: "List masked provider credentials and registry" },
  { key: "provider:write", description: "Create or update encrypted provider credentials" },
  { key: "provider:delete", description: "Delete provider credentials" },
  { key: "org:read", description: "View organization profile and members" },
  { key: "org:manage", description: "Manage organization settings and workspaces" },
  { key: "org:members:manage", description: "Add, update, and remove organization members" },
  { key: "org:invitations:manage", description: "Create, view, and revoke organization invitations" },
  { key: "org:ownership:transfer", description: "Initiate organization ownership transfer" },
  { key: "org:suspend", description: "Suspend and reactivate an organization" },
  { key: "billing:read", description: "View organization billing and subscription state" },
  { key: "billing:manage", description: "Manage organization subscription and payment settings" },
  { key: "workspace:members:manage", description: "Manage workspace-level member roles" },
  { key: "workspace:archive", description: "Archive and restore workspaces" },
  { key: "audit:read", description: "Read tenant-scoped audit logs" },
  { key: "conversation:read", description: "Read workspace conversations, branches, and generations" },
  { key: "conversation:write", description: "Create conversations, send messages, and branch threads" },
  { key: "usage:read", description: "Read workspace token usage and cost summaries" },
  { key: "project:read", description: "Read projects and attached project documents" },
  { key: "project:write", description: "Create and edit projects and upload documents" },
  { key: "project:delete", description: "Delete or archive projects and documents" },
  { key: "artifact:read", description: "Read versioned workspace and conversation artifacts" },
  { key: "artifact:write", description: "Create and update artifact versions" },
  { key: "tool:read", description: "List workspace tools and policies" },
  { key: "tool:execute", description: "Execute policy-authorized tools" },
  { key: "tool:manage", description: "Configure workspace tool permissions and risk overrides" },
  { key: "mcp:read", description: "View configured MCP servers and discovered tools" },
  { key: "mcp:manage", description: "Configure, connect, disconnect, and delete MCP servers" },
  { key: "agent:read", description: "View agent runs, execution steps, and history" },
  { key: "agent:run", description: "Start, resume, and cancel bounded agent runs" },
  { key: "approval:decide", description: "Approve or reject pending human-in-the-loop tool approvals" },
  { key: "profile:read", description: "View specialist agent profiles and versions" },
  { key: "profile:manage", description: "Create, edit, clone, and restore specialist agent profiles" },
  { key: "research:run", description: "Launch controlled browser research sessions" },
  { key: "coding:run", description: "Inspect repositories and run allowlisted coding tasks" },
  { key: "coding:approve", description: "Approve and apply proposed repository code changes" },
  { key: "workflow:read", description: "View visual workflows and execution history" },
  { key: "workflow:manage", description: "Create, edit, and publish visual workflows" },
  { key: "workflow:run", description: "Trigger and cancel workflow executions" },
  { key: "schedule:read", description: "View recurring automation schedules" },
  { key: "schedule:manage", description: "Create, pause, resume, and delete automation schedules" },
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number]["key"];

export const SYSTEM_ROLE_PERMISSIONS: Record<
  "OWNER" | "ADMIN" | "BILLING_ADMIN" | "MEMBER" | "VIEWER",
  readonly PermissionKey[]
> = {
  OWNER: PERMISSIONS.map((p) => p.key),
  ADMIN: [
    "workspace:read",
    "workspace:manage",
    "workspace:members:manage",
    "workspace:archive",
    "provider:read",
    "provider:write",
    "provider:delete",
    "org:read",
    "org:manage",
    "org:members:manage",
    "org:invitations:manage",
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
  ],
  BILLING_ADMIN: [
    "workspace:read",
    "org:read",
    "billing:read",
    "billing:manage",
    "usage:read",
    "audit:read",
  ],
  MEMBER: [
    "workspace:read",
    "provider:read",
    "org:read",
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
  ],
  VIEWER: [
    "workspace:read",
    "org:read",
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
  ],
};

export const PROVIDER_CATALOG = [
  {
    slug: "openai",
    displayName: "OpenAI",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    supportsCustomBaseUrl: true,
  },
  {
    slug: "anthropic",
    displayName: "Anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    requiresApiKey: true,
    supportsCustomBaseUrl: false,
  },
  {
    slug: "gemini",
    displayName: "Google Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresApiKey: true,
    supportsCustomBaseUrl: false,
  },
  {
    slug: "openrouter",
    displayName: "OpenRouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    supportsCustomBaseUrl: false,
  },
  {
    slug: "ollama",
    displayName: "Ollama (Local / Self-Hosted)",
    defaultBaseUrl: "http://127.0.0.1:11434",
    requiresApiKey: false,
    supportsCustomBaseUrl: true,
  },
] as const;

export const ensureBaselineSeedData = async (prisma: PrismaClient): Promise<void> => {
  await prisma.permission.createMany({
    data: PERMISSIONS.map((p) => ({ key: p.key, description: p.description })),
    skipDuplicates: true,
  });

  const allPermissions = await prisma.permission.findMany();
  const permByKey = new Map(allPermissions.map((p) => [p.key, p.id]));

  for (const [roleKey, permKeys] of Object.entries(SYSTEM_ROLE_PERMISSIONS) as Array<
    [keyof typeof SYSTEM_ROLE_PERMISSIONS, readonly PermissionKey[]]
  >) {
    let role = await prisma.role.findFirst({
      where: { key: roleKey, organizationId: null, isSystem: true },
    });
    if (!role) {
      try {
        role = await prisma.role.create({
          data: {
            key: roleKey,
            name: roleKey[0] + roleKey.slice(1).toLowerCase(),
            description: `System ${roleKey} role`,
            isSystem: true,
            organizationId: null,
          },
        });
      } catch {
        role = await prisma.role.findFirstOrThrow({
          where: { key: roleKey, organizationId: null, isSystem: true },
        });
      }
    }

    const rpData = permKeys
      .map((pKey) => permByKey.get(pKey))
      .filter((pid): pid is string => pid !== undefined)
      .map((permissionId) => ({ roleId: role!.id, permissionId }));

    if (rpData.length > 0) {
      await prisma.rolePermission.createMany({
        data: rpData,
        skipDuplicates: true,
      });
    }
  }

  for (const provider of PROVIDER_CATALOG) {
    await prisma.providerRegistry.upsert({
      where: { slug: provider.slug },
      update: {
        displayName: provider.displayName,
        defaultBaseUrl: provider.defaultBaseUrl,
        requiresApiKey: provider.requiresApiKey,
        supportsCustomBaseUrl: provider.supportsCustomBaseUrl,
      },
      create: {
        slug: provider.slug,
        displayName: provider.displayName,
        defaultBaseUrl: provider.defaultBaseUrl,
        requiresApiKey: provider.requiresApiKey,
        supportsCustomBaseUrl: provider.supportsCustomBaseUrl,
        isActive: true,
      },
    });
  }

  // Seed configurable 6-tier SaaS plan catalog without overwriting historical custom pricing
  for (const planDef of DEFAULT_PLAN_CATALOG) {
    const plan = await prisma.plan.upsert({
      where: { slug: planDef.slug },
      update: {
        name: planDef.name,
        description: planDef.description,
        trialDays: planDef.trialDays,
        isCustomEnterprise: planDef.isCustomEnterprise,
      },
      create: {
        slug: planDef.slug,
        tier: planDef.tier,
        name: planDef.name,
        description: planDef.description,
        status: "ACTIVE",
        trialDays: planDef.trialDays,
        isCustomEnterprise: planDef.isCustomEnterprise,
      },
    });

    for (const p of planDef.prices) {
      await prisma.planPrice.upsert({
        where: {
          planId_interval_currency_version: {
            planId: plan.id,
            interval: p.interval,
            currency: p.currency,
            version: 1,
          },
        },
        update: {},
        create: {
          planId: plan.id,
          interval: p.interval,
          currency: p.currency,
          unitAmountMinor: p.unitAmountMinor,
          version: 1,
          isActive: true,
        },
      });
    }

    for (const f of planDef.features) {
      await prisma.planFeature.upsert({
        where: {
          planId_featureKey_version: {
            planId: plan.id,
            featureKey: f.featureKey,
            version: 1,
          },
        },
        update: {
          valueType: f.valueType,
          boolValue: f.boolValue ?? null,
          limitValue: f.limitValue ?? null,
          textValue: f.textValue ?? null,
        },
        create: {
          planId: plan.id,
          featureKey: f.featureKey,
          valueType: f.valueType,
          boolValue: f.boolValue ?? null,
          limitValue: f.limitValue ?? null,
          textValue: f.textValue ?? null,
          version: 1,
        },
      });
    }
  }

  for (const pr of DEFAULT_PRICING_RECORDS) {
    await prisma.usagePricingVersion.upsert({
      where: {
        provider_model_pricingVersion: {
          provider: pr.provider,
          model: pr.model,
          pricingVersion: pr.pricingVersion,
        },
      },
      update: {},
      create: {
        provider: pr.provider,
        model: pr.model,
        pricingVersion: pr.pricingVersion,
        inputPer1MTokensMicros: pr.inputPer1MTokensMicros,
        outputPer1MTokensMicros: pr.outputPer1MTokensMicros,
        cachedPer1MTokensMicros: pr.cachedPer1MTokensMicros,
        currency: pr.currency,
        effectiveFrom: pr.effectiveFrom,
        sourceRef: pr.sourceRef,
      },
    });
  }

  for (const cap of DEFAULT_NORMALIZED_CAPABILITIES) {
    await prisma.modelCapabilityProfile.upsert({
      where: { provider_modelId: { provider: cap.provider, modelId: cap.modelId } },
      create: {
        provider: cap.provider,
        modelId: cap.modelId,
        displayName: cap.displayName,
        availabilityStatus: cap.availabilityStatus,
        privacyClass: cap.privacyClass,
        inputContextLimit: cap.inputContextLimit,
        maxOutputTokens: cap.maxOutputTokens,
        inputModalitiesJson: [...cap.inputModalities],
        outputModalitiesJson: [...cap.outputModalities],
        toolCalling: cap.toolCalling,
        structuredOutput: cap.structuredOutput,
        streaming: cap.streaming,
        jsonMode: cap.jsonMode,
        vision: cap.vision,
        imageInput: cap.imageInput,
        audioInput: cap.audioInput,
        audioOutput: cap.audioOutput,
        videoInput: cap.videoInput,
        reasoning: cap.reasoning,
        codingSuitability: cap.codingSuitability,
        longContextSuitability: cap.longContextSuitability,
        embedding: cap.embedding,
        qualityTier: cap.qualityTier,
        metadataVersion: cap.metadataVersion,
        lastVerifiedAt: new Date(cap.lastVerifiedAt),
      },
      update: {},
    });
  }

  await ensurePlatformRbacSeedData(prisma);
};
