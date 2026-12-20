import "dotenv/config";
import { Redis } from "ioredis";
import { createLogger } from "@nexvision/observability";
import { EnvelopeVault, LocalMasterKeyKmsProvider } from "@nexvision/shared";
import { createEmbeddingProviders, LocalObjectStorage } from "@nexvision/knowledge";
import { loadConfig } from "./config/env.js";
import { createPrismaDatabase } from "./db/prisma.js";
import { ensureBaselineSeedData } from "./db/seed.js";
import { startDocumentWorker } from "./documents/documentQueue.js";
import { ProviderVaultService } from "./vault/providerVaultService.js";
import { HybridRetrievalService } from "./knowledge/hybridRetrievalService.js";
import { tickDueSchedules } from "./routes/schedules.js";
import { BillingService } from "./billing/billingService.js";
import { UsageQuotaService } from "./usage/usageQuotaService.js";

const main = async (): Promise<void> => {
  const config = loadConfig();
  const logger = createLogger({
    level: config.logLevel,
    service: "nexvision-worker",
    environment: config.nodeEnv,
  });

  const db = createPrismaDatabase(config.databaseUrl, {
    max: Math.max(4, Math.floor(config.dbPoolMax / 2)),
    idleTimeoutMillis: config.dbPoolIdleMs,
    connectionTimeoutMillis: config.dbConnectTimeoutMs,
    statementTimeoutMs: config.dbStatementTimeoutMs,
    logger,
  });
  await ensureBaselineSeedData(db.prisma);

  const kms = new LocalMasterKeyKmsProvider({
    activeKeyVersion: config.activeMasterKeyVersion,
    keysByVersion: config.masterKeysByVersion,
  });
  const vaultService = new ProviderVaultService(db.prisma, new EnvelopeVault(kms), {
    allowLocalProviderUrls: config.allowLocalProviderUrls,
  });
  const embeddingProviders = createEmbeddingProviders({
    allowLocalProviderUrls: config.allowLocalProviderUrls,
  });
  const retrievalService = new HybridRetrievalService(
    db.prisma,
    vaultService,
    embeddingProviders,
    logger,
  );

  const storage = new LocalObjectStorage(config.storageLocalDir);
  const handle = startDocumentWorker({
    prisma: db.prisma,
    redisUrl: config.redisUrl,
    storage,
    logger,
    concurrency: config.documentWorkerConcurrency,
    jobTimeoutMs: config.documentJobTimeoutMs,
    onIndexChunks: async (p) => {
      await retrievalService.indexDocumentEmbeddings(p);
    },
  });

  logger.info("nexvision_document_worker_started");

  const schedulerRedis = new Redis(config.redisUrl);
  const recoverStaleRuns = async (): Promise<void> => {
    const expired = await db.prisma.agentRun.updateMany({
      where: {
        status: { in: ["RUNNING", "DELEGATING"] },
        leaseExpiresAt: { lt: new Date() },
      },
      data: {
        status: "TIMED_OUT",
        errorCode: "LEASE_EXPIRED",
        errorMessage: "Worker lease expired; run safely terminated without replaying side effects.",
        completedAt: new Date(),
      },
    });
    if (expired.count > 0) {
      logger.warn({ recoveredCount: expired.count }, "phase6_stale_agent_runs_recovered");
    }
  };
  await recoverStaleRuns();

  const billingService = new BillingService(db.prisma, config, logger);
  const usageQuotaService = new UsageQuotaService(db.prisma, billingService, logger);

  const phase6Timer = setInterval(() => {
    void tickDueSchedules(db.prisma, schedulerRedis, logger).catch((err) => {
      logger.error({ err }, "phase6_schedule_tick_error");
    });
    void recoverStaleRuns().catch((err) => {
      logger.error({ err }, "phase6_stale_recovery_error");
    });
    void billingService.runBackgroundBillingTick().catch((err) => {
      logger.error({ err }, "phase7_billing_tick_error");
    });
    void usageQuotaService.expireStaleReservations().catch((err) => {
      logger.error({ err }, "phase7_usage_reservation_expiry_error");
    });
  }, 30_000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "nexvision_worker_shutting_down");
    clearInterval(phase6Timer);
    await schedulerRedis.quit();
    await handle.close();
    await db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
};

main().catch((err) => {
  console.error("Failed to start NEXVISION document worker:", err);
  process.exit(1);
});
