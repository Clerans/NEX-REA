import "dotenv/config";
import { createLogger } from "@nexvision/observability";
import { loadConfig } from "./config/env.js";
import { createPrismaDatabase } from "./db/prisma.js";
import { ensureBaselineSeedData } from "./db/seed.js";
import { createRedisClient } from "./redis/client.js";
import { createAppWithRuntime } from "./app.js";

const main = async (): Promise<void> => {
  const config = loadConfig();
  const logger = createLogger({
    level: config.logLevel,
    service: "nexvision-api",
    environment: config.nodeEnv,
  });

  const db = createPrismaDatabase(config.databaseUrl, {
    max: config.dbPoolMax,
    idleTimeoutMillis: config.dbPoolIdleMs,
    connectionTimeoutMillis: config.dbConnectTimeoutMs,
    statementTimeoutMs: config.dbStatementTimeoutMs,
    logger,
  });
  const redis = createRedisClient(config.redisUrl, logger);

  await ensureBaselineSeedData(db.prisma);

  const { app, closeRuntime } = createAppWithRuntime({
    config,
    prisma: db.prisma,
    redis,
    logger,
  });

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.nodeEnv }, "nexvision_api_listening");
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "nexvision_api_shutting_down");

    const forceTimer = setTimeout(() => {
      logger.error("Forced shutdown after drain timeout");
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    await Promise.allSettled([closeRuntime(), redis.quit(), db.close()]);
    logger.info("nexvision_api_shutdown_complete");
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
};

main().catch((err) => {
  console.error("Failed to start NEXVISION API:", err);
  process.exit(1);
});
