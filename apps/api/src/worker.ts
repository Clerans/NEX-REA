import "dotenv/config";
import { createLogger } from "@nexvision/observability";
import { EnvelopeVault, LocalMasterKeyKmsProvider } from "@nexvision/shared";
import { createEmbeddingProviders, LocalObjectStorage } from "@nexvision/knowledge";
import { loadConfig } from "./config/env.js";
import { createPrismaDatabase } from "./db/prisma.js";
import { ensureBaselineSeedData } from "./db/seed.js";
import { startDocumentWorker } from "./documents/documentQueue.js";
import { ProviderVaultService } from "./vault/providerVaultService.js";
import { HybridRetrievalService } from "./knowledge/hybridRetrievalService.js";

const main = async (): Promise<void> => {
  const config = loadConfig();
  const logger = createLogger({
    level: config.logLevel,
    service: "nexvision-worker",
    environment: config.nodeEnv,
  });

  const db = createPrismaDatabase(config.databaseUrl);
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
    onIndexChunks: async (p) => {
      await retrievalService.indexDocumentEmbeddings(p);
    },
  });

  logger.info("nexvision_document_worker_started");

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "nexvision_worker_shutting_down");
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
