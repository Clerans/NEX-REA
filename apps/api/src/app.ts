import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Redis } from "ioredis";
import type { AppLogger } from "@nexvision/observability";
import { appError, EnvelopeVault, LocalMasterKeyKmsProvider, type DnsResolver } from "@nexvision/shared";
import { createProviderAdapterRegistry, type ProviderAdapterRegistry } from "@nexvision/providers";
import { ModelRegistry, ModelRouter, RedisCircuitBreaker } from "@nexvision/routing";
import { ConversationOrchestrator, MeteringService } from "@nexvision/conversations";
import {
  createEmbeddingProviders,
  LocalObjectStorage,
  type ObjectStoragePort,
} from "@nexvision/knowledge";
import { HybridRetrievalService } from "./knowledge/hybridRetrievalService.js";
import type { AppConfig } from "./config/env.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { LoginBruteForceGuard } from "./auth/bruteforce.js";
import { AuthService } from "./auth/authService.js";
import { SecurityService } from "./auth/securityService.js";
import { ProviderVaultService } from "./vault/providerVaultService.js";
import { PrismaConversationRepository } from "./conversations/prismaConversationRepository.js";
import { PrismaMeteringRepository } from "./conversations/prismaMeteringRepository.js";
import { RedisStreamBroker } from "./conversations/redisStreamBroker.js";
import {
  createBullMqRedisConnection,
  createDocumentQueue,
  startDocumentWorker,
} from "./documents/documentQueue.js";
import { correlationIdMiddleware } from "./middleware/correlationId.js";
import { requestLoggerMiddleware } from "./middleware/requestLogger.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { createAuthenticateMiddleware } from "./middleware/authenticate.js";
import { createErrorHandler } from "./middleware/errorHandler.js";
import { createHealthRouter } from "./routes/health.js";
import { createAuthRouter } from "./routes/auth.js";
import { createWorkspacesRouter } from "./routes/workspaces.js";
import { createOrganizationsRouter } from "./routes/organizations.js";
import { createProvidersRouter } from "./routes/providers.js";
import { createConversationsRouter } from "./routes/conversations.js";
import { createGenerationsRouter } from "./routes/generations.js";
import { createRoutingRouter } from "./routes/routing.js";
import { createUsageRouter } from "./routes/usage.js";
import { createProjectsRouter } from "./routes/projects.js";
import { createDocumentsRouter } from "./routes/documents.js";
import { createArtifactsRouter } from "./routes/artifacts.js";
import { createMemoriesRouter } from "./routes/memories.js";
import { createMcpRouter } from "./routes/mcp.js";
import { createToolsRouter } from "./routes/tools.js";
import { createApprovalsRouter } from "./routes/approvals.js";
import { createAgentsRouter } from "./routes/agents.js";
import { createAgentProfilesRouter } from "./routes/agentProfiles.js";
import { createAgentRunsRouter } from "./routes/agentRuns.js";
import { createResearchRouter } from "./routes/research.js";
import { createCodingRouter } from "./routes/coding.js";
import { createWorkflowsRouter } from "./routes/workflows.js";
import { createSchedulesRouter } from "./routes/schedules.js";
import { createInvitationsRouter } from "./routes/invitations.js";
import { createBillingRouter, createBillingWebhookRouter } from "./routes/billing.js";
import { createAdminRouter } from "./routes/admin.js";
import { createOnboardingRouter } from "./routes/onboarding.js";
import { OnboardingService } from "./onboarding/onboardingService.js";
import {
  createHttpTelemetryMiddleware,
  createPlatformTelemetry,
} from "./observability/telemetry.js";
import { AgentPlatformService } from "./agents/agentPlatformService.js";
import { createNoopInvitationNotifier, TenancyService } from "./tenancy/tenancyService.js";
import { BillingService } from "./billing/billingService.js";
import { UsageQuotaService } from "./usage/usageQuotaService.js";
import { RoutingIntelligenceService } from "./routing/routingIntelligenceService.js";

export interface AppDependencies {
  readonly config: AppConfig;
  readonly prisma: PrismaClient;
  readonly redis: Redis;
  readonly logger: AppLogger;
  readonly dnsResolver?: DnsResolver;
  readonly adapters?: ProviderAdapterRegistry;
  readonly modelRegistry?: ModelRegistry;
  readonly objectStorage?: ObjectStoragePort;
  readonly testAllowHttpLocalhost?: boolean;
}

export interface CreatedAppHandle {
  readonly app: Express;
  readonly agentPlatform: AgentPlatformService;
  readonly closeRuntime: () => Promise<void>;
}

export const createAppWithRuntime = (deps: AppDependencies): CreatedAppHandle => {
  const { config, prisma, redis, logger } = deps;
  const app = express();

  app.disable("x-powered-by");
  if (config.nodeEnv === "production") {
    app.set("trust proxy", 1);
  }
  app.use(correlationIdMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: "same-origin" },
    }),
  );
  app.use(
    cors({
      origin: config.appOrigin,
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Correlation-Id",
        "X-Request-Id",
        "Idempotency-Key",
        "Last-Event-ID",
      ],
    }),
  );
  app.use(
    express.json({
      limit: "2mb",
      verify: (req, _res, buf) => {
        (req as { rawBody?: string }).rawBody = buf.toString("utf8");
      },
    }),
  );
  app.use(cookieParser());
  app.use((req, res, next) => {
    // Bound standard JSON API requests without prematurely cutting off SSE streams
    const isStreamRoute =
      req.path.endsWith("/events") ||
      (req.path.includes("/conversations/") && req.path.endsWith("/messages")) ||
      req.headers.accept?.includes("text/event-stream");
    if (!isStreamRoute) {
      res.setTimeout(config.apiRequestTimeoutMs, () => {
        if (!res.headersSent) {
          res.status(504).json({
            error: {
              code: "REQUEST_TIMEOUT",
              message: "Request processing exceeded configured timeout.",
              correlationId: req.correlationId,
            },
          });
        }
      });
    }
    next();
  });
  const bullConnection = createBullMqRedisConnection(config.redisUrl, logger);
  const documentQueue = createDocumentQueue(bullConnection);
  const telemetry = createPlatformTelemetry({ prisma, redis, documentQueue });
  app.use(createHttpTelemetryMiddleware(telemetry));
  app.use(requestLoggerMiddleware(logger, telemetry.tracer));

  const apiLimiter = createRateLimiter(redis, {
    bucket: "api",
    maxRequests: config.nodeEnv === "test" ? 1000 : 200,
    windowMs: 60_000,
  });
  const authLimiter = createRateLimiter(redis, {
    bucket: "auth",
    maxRequests: config.nodeEnv === "test" ? 300 : 30,
    windowMs: 60_000,
  });

  const kms = new LocalMasterKeyKmsProvider({
    activeKeyVersion: config.activeMasterKeyVersion,
    keysByVersion: config.masterKeysByVersion,
  });
  const envelopeVault = new EnvelopeVault(kms);
  const vaultService = new ProviderVaultService(prisma, envelopeVault, {
    allowLocalProviderUrls: config.allowLocalProviderUrls,
    ...(deps.dnsResolver ? { dnsResolver: deps.dnsResolver } : {}),
    ...(deps.testAllowHttpLocalhost ? { testAllowHttpLocalhost: true } : {}),
  });

  const bruteForce = new LoginBruteForceGuard(redis);
  const securityService = new SecurityService(prisma, config, envelopeVault, redis, logger);
  const authService = new AuthService(prisma, config, bruteForce, securityService);
  const authenticate = createAuthenticateMiddleware(prisma, config.sessionSecret);

  // Phase 2 domain services
  const adapters =
    deps.adapters ??
    createProviderAdapterRegistry({
      allowLocalProviderUrls: config.allowLocalProviderUrls,
      ...(deps.dnsResolver ? { dnsResolver: deps.dnsResolver } : {}),
      ...(deps.testAllowHttpLocalhost ? { testAllowHttpLocalhost: true } : {}),
    });
  const modelRegistry = deps.modelRegistry ?? new ModelRegistry();
  const billingService = new BillingService(prisma, config, logger);
  const usageQuotaService = new UsageQuotaService(prisma, billingService, logger);
  const circuitBreaker = new RedisCircuitBreaker(redis);
  const routingIntelligence = new RoutingIntelligenceService(
    prisma,
    modelRegistry,
    circuitBreaker,
    billingService,
    usageQuotaService,
    logger,
  );
  const onboardingService = new OnboardingService(
    prisma,
    securityService,
    billingService,
    vaultService,
    usageQuotaService,
    adapters,
    logger,
  );
  const router = new ModelRouter(modelRegistry, adapters, circuitBreaker);
  const conversationRepo = new PrismaConversationRepository(prisma);
  const meteringRepo = new PrismaMeteringRepository(prisma, usageQuotaService);
  const meteringService = new MeteringService(meteringRepo);
  const streamBroker = new RedisStreamBroker(redis);
  const objectStorage = deps.objectStorage ?? new LocalObjectStorage(config.storageLocalDir);
  const embeddingProviders = createEmbeddingProviders({
    allowLocalProviderUrls: config.allowLocalProviderUrls,
    ...(deps.testAllowHttpLocalhost ? { testAllowHttpLocalhost: true } : {}),
  });
  const retrievalService = new HybridRetrievalService(
    prisma,
    vaultService,
    embeddingProviders,
    logger,
  );
  const agentPlatform = new AgentPlatformService(
    prisma,
    config,
    vaultService,
    envelopeVault,
    router,
    modelRegistry,
    retrievalService,
    logger,
    {
      ...(deps.dnsResolver ? { dnsResolver: deps.dnsResolver } : {}),
      ...(deps.testAllowHttpLocalhost ? { testAllowHttpLocalhost: true } : {}),
    },
  );
  void agentPlatform.persistence.recoverInterruptedRuns().catch((err) => {
    logger.warn({ err }, "agent_startup_recovery_warning");
  });
  const approvalExpiryTimer = setInterval(() => {
    void agentPlatform.persistence.expireStaleApprovals().catch(() => undefined);
  }, 30_000);
  approvalExpiryTimer.unref();
  const inlineWorkerHandle = config.enableInlineWorker
    ? startDocumentWorker({
        prisma,
        redisUrl: config.redisUrl,
        storage: objectStorage,
        logger,
        onIndexChunks: async (p) => {
          await retrievalService.indexDocumentEmbeddings(p);
        },
      })
    : null;
  const orchestrator = new ConversationOrchestrator(
    conversationRepo,
    router,
    modelRegistry,
    meteringService,
    streamBroker,
    logger,
  );

  app.use(
    "/api/v1/health",
    createHealthRouter(prisma, redis, {
      requireWorkerHealth: config.requireWorkerHealth,
      documentQueue,
    }),
  );
  const tenancyService = new TenancyService(prisma, createNoopInvitationNotifier(logger));
  app.use("/api/v1/billing/webhooks", createBillingWebhookRouter({ billingService, config }));
  app.use("/api/v1", apiLimiter);
  app.use(
    "/api/v1/auth",
    createAuthRouter({
      authService,
      securityService,
      config,
      authenticate,
      authRateLimiter: authLimiter,
    }),
  );
  app.use("/api/v1/workspaces", createWorkspacesRouter({ prisma, authenticate, tenancyService }));
  app.use(
    "/api/v1/organizations",
    createOrganizationsRouter({ prisma, authenticate, tenancyService, securityService }),
  );
  app.use("/api/v1", createInvitationsRouter({ prisma, authenticate, tenancyService }));
  app.use("/api/v1", createBillingRouter({ prisma, authenticate, billingService }));
  app.use("/api/v1", createProvidersRouter({ prisma, authenticate, vaultService }));
  app.use(
    "/api/v1",
    createConversationsRouter({
      prisma,
      authenticate,
      repo: conversationRepo,
      orchestrator,
      broker: streamBroker,
      vaultService,
      modelRegistry,
      retrievalService,
    }),
  );
  app.use("/api/v1", createProjectsRouter({ prisma, authenticate }));
  app.use("/api/v1", createMemoriesRouter({ prisma, authenticate }));
  app.use(
    "/api/v1",
    createDocumentsRouter({
      prisma,
      authenticate,
      queue: documentQueue,
      storage: objectStorage,
      retrievalService,
      usageQuotaService,
    }),
  );
  app.use("/api/v1", createArtifactsRouter({ prisma, authenticate }));
  app.use(
    "/api/v1/generations",
    createGenerationsRouter({
      prisma,
      authenticate,
      repo: conversationRepo,
      broker: streamBroker,
    }),
  );
  app.use(
    "/api/v1",
    createRoutingRouter({
      prisma,
      authenticate,
      registry: modelRegistry,
      circuitBreaker,
      routingIntelligence,
    }),
  );
  app.use(
    "/api/v1",
    createUsageRouter({
      prisma,
      authenticate,
      meteringRepo,
      usageQuotaService,
    }),
  );
  app.use("/api/v1", createMcpRouter({ prisma, authenticate, agentPlatform }));
  app.use("/api/v1", createToolsRouter({ prisma, authenticate, agentPlatform }));
  app.use("/api/v1", createApprovalsRouter({ prisma, authenticate, agentPlatform }));
  app.use("/api/v1", createAgentsRouter({ prisma, authenticate, agentPlatform, retrievalService }));
  app.use("/api/v1", createAgentProfilesRouter({ prisma, authenticate }));
  app.use("/api/v1", createAgentRunsRouter({ prisma, authenticate, agentPlatform, usageQuotaService }));
  app.use("/api/v1", createResearchRouter({ prisma, authenticate, config, usageQuotaService }));
  app.use("/api/v1", createCodingRouter({ prisma, authenticate, config, usageQuotaService }));
  app.use("/api/v1", createWorkflowsRouter({ prisma, authenticate, agentPlatform, retrievalService, usageQuotaService }));
  app.use("/api/v1", createSchedulesRouter({ prisma, redis, authenticate, config, logger }));
  app.use(
    "/api/v1/onboarding",
    createOnboardingRouter({
      prisma,
      authenticate,
      onboardingService,
      billingService,
    }),
  );
  app.use(
    "/api/v1/admin",
    createAdminRouter({
      prisma,
      redis,
      authenticate,
      tenancyService,
      billingService,
      usageQuotaService,
      routingIntelligence,
      documentQueue,
      telemetry,
      onboardingService,
    }),
  );

  app.use((_req, _res, next) => {
    next(appError("NOT_FOUND", "Endpoint not found.", 404));
  });

  app.use(createErrorHandler(logger, telemetry));

  return {
    app,
    agentPlatform,
    closeRuntime: async () => {
      clearInterval(approvalExpiryTimer);
      await telemetry.tracer.shutdown();
      await agentPlatform.close();
      if (inlineWorkerHandle) {
        await inlineWorkerHandle.close();
      }
      await documentQueue.close();
      await bullConnection.quit();
      await streamBroker.close();
    },
  };
};

export const createApp = (deps: AppDependencies): Express => createAppWithRuntime(deps).app;
