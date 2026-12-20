import { randomUUID } from "node:crypto";
import { appError } from "@nexvision/shared";
import type { AppLogger } from "@nexvision/observability";
import type { ProviderAdapterRegistry, ProviderSlug } from "@nexvision/providers";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { SecurityService } from "../auth/securityService.js";
import type { BillingService } from "../billing/billingService.js";
import type { ProviderVaultService } from "../vault/providerVaultService.js";
import type { UsageQuotaService } from "../usage/usageQuotaService.js";
import { assertPermission, resolveOrganizationAccess } from "../rbac/policy.js";

export type OnboardingStepId =
  | "account_security"
  | "organization_setup"
  | "workspace_setup"
  | "plan_review"
  | "provider_setup"
  | "first_interaction"
  | "team_invitations"
  | "feature_tour";

export interface OnboardingStepDefinition {
  readonly id: OnboardingStepId;
  readonly title: string;
  readonly description: string;
  readonly optional: boolean;
}

export const ONBOARDING_STEP_DEFINITIONS: readonly OnboardingStepDefinition[] = [
  {
    id: "account_security",
    title: "Account & Security",
    description: "Verify your email address and configure two-factor authentication.",
    optional: false,
  },
  {
    id: "organization_setup",
    title: "Organization",
    description: "Create an organization or continue with your personal workspace.",
    optional: true,
  },
  {
    id: "workspace_setup",
    title: "Workspace",
    description: "Set up your first workspace for conversations, projects, and documents.",
    optional: false,
  },
  {
    id: "plan_review",
    title: "Plan & Quotas",
    description: "Review your subscription tier, included entitlements, and usage limits.",
    optional: true,
  },
  {
    id: "provider_setup",
    title: "AI Provider",
    description: "Connect OpenAI, Anthropic, Gemini, OpenRouter, or Ollama in the encrypted vault.",
    optional: false,
  },
  {
    id: "first_interaction",
    title: "First AI Interaction",
    description: "Send your first prompt and verify a real AI response & usage record.",
    optional: false,
  },
  {
    id: "team_invitations",
    title: "Invite Team",
    description: "Invite teammates with role-based permissions.",
    optional: true,
  },
  {
    id: "feature_tour",
    title: "Product Tour",
    description: "Explore Projects, Documents, Agents, Workflows, and Artifacts.",
    optional: true,
  },
];

export class OnboardingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly securityService: SecurityService,
    private readonly billingService: BillingService,
    private readonly vaultService: ProviderVaultService,
    private readonly usageQuotaService: UsageQuotaService,
    private readonly adapters: ProviderAdapterRegistry,
    private readonly logger: AppLogger,
  ) {}

  private async ensureProgressRow(userId: string) {
    const existing = await this.prisma.userOnboardingProgress.findUnique({ where: { userId } });
    if (existing) return existing;
    try {
      return await this.prisma.userOnboardingProgress.create({
        data: {
          userId,
          journeyType: "INDIVIDUAL",
          currentStep: "account_security",
          status: "NOT_STARTED",
          completedStepsJson: [],
          skippedStepsJson: [],
          metadataJson: {},
        },
      });
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        const retry = await this.prisma.userOnboardingProgress.findUnique({ where: { userId } });
        if (retry) return retry;
      }
      throw err;
    }
  }

  private async recordEventIdempotent(params: {
    readonly userId: string;
    readonly organizationId?: string | null;
    readonly eventKey: string;
    readonly eventType: string;
    readonly stepId?: string;
    readonly metadata?: Record<string, unknown>;
  }) {
    try {
      await this.prisma.onboardingStepEvent.create({
        data: {
          userId: params.userId,
          organizationId: params.organizationId ?? null,
          eventKey: params.eventKey,
          eventType: params.eventType,
          stepId: params.stepId ?? null,
          ...(params.metadata ? { metadataJson: params.metadata as Prisma.InputJsonValue } : {}),
        },
      });
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        return;
      }
      throw err;
    }
  }

  private async recordNotificationIdempotent(params: {
    readonly userId: string;
    readonly notificationKey: string;
    readonly eventType: string;
    readonly metadata?: Record<string, unknown>;
  }) {
    try {
      await this.prisma.onboardingNotification.create({
        data: {
          userId: params.userId,
          notificationKey: params.notificationKey,
          eventType: params.eventType,
          status: "DEFERRED_NO_PROVIDER",
          ...(params.metadata ? { metadataJson: params.metadata as Prisma.InputJsonValue } : {}),
        },
      });
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        return;
      }
      this.logger.warn({ err }, "onboarding_notification_record_failed");
    }
  }

  public async getOnboardingState(userId: string) {
    const [progress, user, mfaCfg, orgMemberships, workspaces, credentials, completedGen, orgMfaReq] =
      await Promise.all([
        this.ensureProgressRow(userId),
        this.prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, displayName: true, emailVerifiedAt: true },
        }),
        this.prisma.userMfaConfiguration.findUnique({
          where: { userId },
          select: { status: true },
        }),
        this.prisma.organizationMembership.findMany({
          where: { userId, status: "ACTIVE" },
          include: {
            organization: { select: { id: true, name: true, slug: true, status: true } },
            role: { select: { key: true } },
          },
        }),
        this.prisma.workspace.findMany({
          where: { OR: [{ ownerUserId: userId }, { members: { some: { userId } } }] },
          select: { id: true, name: true, slug: true, type: true, status: true, organizationId: true },
        }),
        this.prisma.providerCredential.findMany({
          where: {
            isEnabled: true,
            workspace: { OR: [{ ownerUserId: userId }, { members: { some: { userId } } }] },
          },
          select: {
            id: true,
            workspaceId: true,
            label: true,
            keyMask: true,
            lastVerifiedAt: true,
            provider: { select: { slug: true, displayName: true } },
          },
        }),
        this.prisma.generation.findFirst({
          where: { requestedById: userId, status: "COMPLETED" },
          orderBy: { completedAt: "asc" },
          select: { id: true, completedAt: true, workspaceId: true },
        }),
        this.securityService.evaluateOrganizationMfaRequirement(userId),
      ]);

    const completedSet = new Set<string>(
      Array.isArray(progress.completedStepsJson) ? (progress.completedStepsJson as string[]) : [],
    );
    const skippedSet = new Set<string>(
      Array.isArray(progress.skippedStepsJson) ? (progress.skippedStepsJson as string[]) : [],
    );

    const emailVerified = Boolean(user?.emailVerifiedAt);
    const mfaEnabled = mfaCfg?.status === "ENABLED";
    const securitySatisfied = emailVerified && (!orgMfaReq || mfaEnabled);

    return {
      progress: {
        ...progress,
        completedSteps: Array.from(completedSet),
        skippedSteps: Array.from(skippedSet),
      },
      domainSignals: {
        emailVerified,
        mfaEnabled,
        organizationMfaRequired: orgMfaReq,
        securitySatisfied,
        organizationCount: orgMemberships.length,
        workspaceCount: workspaces.length,
        configuredProviderCount: credentials.length,
        firstCompletedGenerationId: completedGen?.id ?? null,
        firstInteractionAt: completedGen?.completedAt ?? progress.firstInteractionAt,
      },
      organizations: orgMemberships.map((m) => ({
        ...m.organization,
        roleKey: m.role.key,
      })),
      workspaces,
      configuredProviders: credentials,
      steps: ONBOARDING_STEP_DEFINITIONS.map((s) => ({
        ...s,
        completed: completedSet.has(s.id),
        skipped: skippedSet.has(s.id),
      })),
    };
  }

  public async startOnboarding(
    userId: string,
    input: { readonly journeyType?: "INDIVIDUAL" | "TEAM" | "ENTERPRISE" },
  ) {
    const progress = await this.ensureProgressRow(userId);
    const now = new Date();
    const updated = await this.prisma.userOnboardingProgress.update({
      where: { userId },
      data: {
        ...(input.journeyType ? { journeyType: input.journeyType } : {}),
        status: progress.status === "NOT_STARTED" ? "IN_PROGRESS" : progress.status,
        startedAt: progress.startedAt ?? now,
        lastActivityAt: now,
      },
    });

    await this.recordEventIdempotent({
      userId,
      eventKey: "onboarding.started",
      eventType: "onboarding.started",
      metadata: { journeyType: updated.journeyType },
    });
    await this.recordNotificationIdempotent({
      userId,
      notificationKey: "welcome",
      eventType: "WELCOME",
    });

    return this.getOnboardingState(userId);
  }

  public async completeStep(userId: string, stepId: OnboardingStepId) {
    const state = await this.getOnboardingState(userId);

    // Server-side validation of actual domain state before accepting step completion
    switch (stepId) {
      case "account_security":
        if (!state.domainSignals.emailVerified) {
          throw appError(
            "CONFLICT",
            "Email verification must be completed before marking account security complete.",
            409,
          );
        }
        if (state.domainSignals.organizationMfaRequired && !state.domainSignals.mfaEnabled) {
          throw appError(
            "CONFLICT",
            "Organization security policy requires MFA enrollment before continuing.",
            409,
          );
        }
        break;
      case "organization_setup":
        if (state.progress.journeyType === "ENTERPRISE" && state.domainSignals.organizationCount === 0) {
          throw appError(
            "CONFLICT",
            "Enterprise onboarding requires creating or joining an organization.",
            409,
          );
        }
        break;
      case "workspace_setup":
        if (state.domainSignals.workspaceCount === 0) {
          throw appError("CONFLICT", "At least one workspace is required.", 409);
        }
        break;
      case "provider_setup":
        if (state.domainSignals.configuredProviderCount === 0) {
          throw appError(
            "CONFLICT",
            "Configure at least one enabled AI provider credential in the encrypted vault first.",
            409,
          );
        }
        break;
      case "first_interaction":
        if (!state.domainSignals.firstCompletedGenerationId) {
          throw appError(
            "CONFLICT",
            "Complete at least one real AI generation before marking activation complete.",
            409,
          );
        }
        break;
      case "plan_review":
      case "team_invitations":
      case "feature_tour":
        break;
    }

    const completed = new Set(state.progress.completedSteps);
    completed.add(stepId);
    const skipped = state.progress.skippedSteps.filter((s) => s !== stepId);

    const nextStep =
      ONBOARDING_STEP_DEFINITIONS.find((s) => !completed.has(s.id) && !skipped.includes(s.id))?.id ??
      "completed";

    const allMandatoryDone =
      completed.has("account_security") &&
      completed.has("workspace_setup") &&
      completed.has("provider_setup") &&
      completed.has("first_interaction");

    const now = new Date();
    await this.prisma.userOnboardingProgress.update({
      where: { userId },
      data: {
        completedStepsJson: Array.from(completed),
        skippedStepsJson: skipped,
        currentStep: nextStep,
        status: allMandatoryDone ? "COMPLETED" : "IN_PROGRESS",
        ...(stepId === "first_interaction"
          ? { firstInteractionAt: state.domainSignals.firstInteractionAt ?? now }
          : {}),
        ...(stepId === "feature_tour" ? { tourCompleted: true } : {}),
        ...(allMandatoryDone ? { completedAt: state.progress.completedAt ?? now } : {}),
        lastActivityAt: now,
      },
    });

    await this.recordEventIdempotent({
      userId,
      eventKey: `step.completed.${stepId}`,
      eventType:
        stepId === "first_interaction"
          ? "onboarding.first_ai_interaction"
          : "onboarding.step.completed",
      stepId,
    });

    if (allMandatoryDone) {
      await this.recordEventIdempotent({
        userId,
        eventKey: "onboarding.completed",
        eventType: "onboarding.completed",
      });
    }

    return this.getOnboardingState(userId);
  }

  public async skipStep(userId: string, stepId: OnboardingStepId) {
    const def = ONBOARDING_STEP_DEFINITIONS.find((s) => s.id === stepId);
    if (!def) throw appError("NOT_FOUND", `Unknown onboarding step '${stepId}'.`, 404);
    const state = await this.getOnboardingState(userId);

    if (!def.optional) {
      throw appError("FORBIDDEN", `Mandatory onboarding step '${stepId}' cannot be skipped.`, 403);
    }
    if (stepId === "organization_setup" && state.progress.journeyType === "ENTERPRISE") {
      throw appError("FORBIDDEN", "Enterprise onboarding requires organization setup.", 403);
    }

    const skipped = new Set(state.progress.skippedSteps);
    if (!state.progress.completedSteps.includes(stepId)) {
      skipped.add(stepId);
    }

    await this.prisma.userOnboardingProgress.update({
      where: { userId },
      data: {
        skippedStepsJson: Array.from(skipped),
        ...(stepId === "feature_tour" ? { tourCompleted: true } : {}),
        lastActivityAt: new Date(),
      },
    });

    await this.recordEventIdempotent({
      userId,
      eventKey: `step.skipped.${stepId}`,
      eventType: "onboarding.step.skipped",
      stepId,
    });

    return this.getOnboardingState(userId);
  }

  public async createOnboardingOrganization(params: {
    readonly userId: string;
    readonly name: string;
    readonly industry?: string | undefined;
    readonly companySize?: string | undefined;
    readonly country?: string | undefined;
    readonly intendedUsage?: string | undefined;
    readonly idempotencyKey?: string | undefined;
    readonly correlationId: string;
    readonly ipAddress: string;
  }) {
    await this.ensureProgressRow(params.userId);
    const slugBase = params.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);

    if (params.idempotencyKey) {
      const existingEvent = await this.prisma.onboardingStepEvent.findUnique({
        where: {
          userId_eventKey: {
            userId: params.userId,
            eventKey: `org.idemp.${params.idempotencyKey}`,
          },
        },
      });
      if (existingEvent?.organizationId) {
        const existingOrg = await this.prisma.organization.findUnique({
          where: { id: existingEvent.organizationId },
        });
        if (existingOrg) {
          return { organization: existingOrg, deduplicated: true };
        }
      }
    }

    const ownerRole = await this.prisma.role.findFirst({
      where: { key: "OWNER", isSystem: true, organizationId: null },
    });
    if (!ownerRole) throw appError("INTERNAL_ERROR", "System OWNER role not seeded.", 500);

    const slug = `${slugBase || "org"}-${randomUUID().slice(0, 8)}`;
    try {
      const org = await this.prisma.$transaction(async (tx) => {
        const created = await tx.organization.create({
          data: {
            name: params.name,
            slug,
            createdById: params.userId,
          },
        });
        await tx.organizationMembership.create({
          data: {
            organizationId: created.id,
            userId: params.userId,
            roleId: ownerRole.id,
            status: "ACTIVE",
          },
        });
        await tx.organizationSecurityPolicy.create({
          data: {
            organizationId: created.id,
            mfaPolicy: "MFA_OPTIONAL",
            updatedById: params.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: created.id,
            actorUserId: params.userId,
            action: "onboarding.organization_created",
            resourceType: "organization",
            resourceId: created.id,
            correlationId: params.correlationId,
            ipAddress: params.ipAddress,
            metadataJson: {
              ...(params.industry ? { industry: params.industry } : {}),
              ...(params.companySize ? { companySize: params.companySize } : {}),
              ...(params.country ? { country: params.country } : {}),
              ...(params.intendedUsage ? { intendedUsage: params.intendedUsage } : {}),
            },
          },
        });
        await tx.onboardingStepEvent.create({
          data: {
            userId: params.userId,
            organizationId: created.id,
            eventKey: params.idempotencyKey
              ? `org.idemp.${params.idempotencyKey}`
              : `org.created.${created.id}`,
            eventType: "onboarding.organization.created",
            stepId: "organization_setup",
          },
        });
        return created;
      });

      return { organization: org, deduplicated: false };
    } catch (err) {
      if (
        params.idempotencyKey &&
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        const existingEvent = await this.prisma.onboardingStepEvent.findUnique({
          where: {
            userId_eventKey: {
              userId: params.userId,
              eventKey: `org.idemp.${params.idempotencyKey}`,
            },
          },
        });
        if (existingEvent?.organizationId) {
          const existingOrg = await this.prisma.organization.findUnique({
            where: { id: existingEvent.organizationId },
          });
          if (existingOrg) {
            return { organization: existingOrg, deduplicated: true };
          }
        }
      }
      throw err;
    }
  }

  public async createOnboardingWorkspace(params: {
    readonly userId: string;
    readonly organizationId?: string | undefined;
    readonly name: string;
    readonly correlationId: string;
    readonly ipAddress: string;
  }) {
    if (params.organizationId) {
      const access = await resolveOrganizationAccess(
        this.prisma,
        params.userId,
        params.organizationId,
      );
      assertPermission(access.permissions, "org:manage");
    }

    const slugBase = params.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);

    const ws = await this.prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: {
          type: params.organizationId ? "ORGANIZATION" : "PERSONAL",
          name: params.name,
          slug: `${slugBase || "workspace"}-${randomUUID().slice(0, 8)}`,
          ownerUserId: params.organizationId ? null : params.userId,
          organizationId: params.organizationId ?? null,
        },
      });
      if (params.organizationId) {
        await tx.workspaceMember.create({
          data: {
            workspaceId: created.id,
            userId: params.userId,
            role: "OWNER",
          },
        });
      }
      await tx.auditLog.create({
        data: {
          workspaceId: created.id,
          organizationId: params.organizationId ?? null,
          actorUserId: params.userId,
          action: "onboarding.workspace_created",
          resourceType: "workspace",
          resourceId: created.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
        },
      });
      return created;
    });

    await this.recordEventIdempotent({
      userId: params.userId,
      organizationId: params.organizationId ?? null,
      eventKey: `ws.created.${ws.id}`,
      eventType: "onboarding.workspace.created",
      stepId: "workspace_setup",
    });

    return { workspace: ws };
  }

  public async testWorkspaceProviderConnection(params: {
    readonly workspaceId: string;
    readonly credentialId: string;
    readonly userId: string;
  }) {
    const decrypted = await this.vaultService.decryptCredentialForDispatch(
      params.workspaceId,
      params.credentialId,
    );
    const adapter = this.adapters.get(decrypted.providerSlug as ProviderSlug);
    if (!adapter) {
      return { ok: false, providerSlug: decrypted.providerSlug, error: "Unsupported provider adapter." };
    }

    try {
      const models = await adapter.listModels({
        provider: decrypted.providerSlug as ProviderSlug,
        apiKey: decrypted.apiKey,
        baseUrl: decrypted.baseUrl ?? "",
      });
      await this.prisma.providerCredential.update({
        where: { id: params.credentialId },
        data: { lastVerifiedAt: new Date() },
      });
      await this.recordEventIdempotent({
        userId: params.userId,
        eventKey: `provider.verified.${params.credentialId}`,
        eventType: "onboarding.provider.configured",
        stepId: "provider_setup",
      });
      return { ok: true, providerSlug: decrypted.providerSlug, modelCount: models.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Provider connection check failed.";
      return { ok: false, providerSlug: decrypted.providerSlug, error: msg.slice(0, 200) };
    }
  }

  public async getPlatformActivationAnalytics() {
    const [totalJourneys, completedJourneys, firstInteractions, verifiedUsers, eventCounts] =
      await Promise.all([
        this.prisma.userOnboardingProgress.count(),
        this.prisma.userOnboardingProgress.count({ where: { status: "COMPLETED" } }),
        this.prisma.userOnboardingProgress.count({ where: { firstInteractionAt: { not: null } } }),
        this.prisma.user.count({ where: { emailVerifiedAt: { not: null } } }),
        this.prisma.onboardingStepEvent.groupBy({
          by: ["eventType"],
          _count: { id: true },
        }),
      ]);

    return {
      totalJourneys,
      completedJourneys,
      firstInteractionCount: firstInteractions,
      verifiedUsers,
      completionRate: totalJourneys > 0 ? Number((completedJourneys / totalJourneys).toFixed(4)) : 0,
      firstInteractionRate:
        totalJourneys > 0 ? Number((firstInteractions / totalJourneys).toFixed(4)) : 0,
      eventCounts: eventCounts.map((e) => ({ eventType: e.eventType, count: e._count.id })),
    };
  }
}
