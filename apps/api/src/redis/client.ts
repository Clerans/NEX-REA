import { Redis } from "ioredis";
import type { AppLogger } from "@nexvision/observability";

export const createRedisClient = (redisUrl: string, logger: AppLogger): Redis => {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  client.on("error", (err) => {
    logger.error({ err }, "Redis client error");
  });

  return client;
};
