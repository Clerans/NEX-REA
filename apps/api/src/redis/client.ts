import { Redis } from "ioredis";
import type { AppLogger } from "@nexvision/observability";

export const createRedisClient = (redisUrl: string, logger: AppLogger): Redis => {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: false,
    connectTimeout: 5_000,
    keepAlive: 10_000,
    retryStrategy: (times: number) => Math.min(times * 150, 5_000),
  });

  client.on("error", (err) => {
    logger.error({ err }, "Redis client error");
  });

  client.on("reconnecting", (delayMs: number) => {
    logger.warn({ delayMs }, "Redis client reconnecting");
  });

  client.on("ready", () => {
    logger.info("Redis client ready");
  });

  return client;
};
