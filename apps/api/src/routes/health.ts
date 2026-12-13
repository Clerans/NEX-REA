import { Router } from "express";
import type { Redis } from "ioredis";
import { runHealthChecks } from "@nexvision/observability";
import type { PrismaClient } from "../generated/prisma/client.js";

import { WORKER_HEARTBEAT_KEY } from "../documents/documentQueue.js";

const checkWorkerHeartbeat = async (redis: Redis): Promise<void> => {
  const hb = await redis.get(WORKER_HEARTBEAT_KEY);
  if (!hb) {
    throw new Error("Document worker heartbeat missing or expired");
  }
  const ts = Date.parse(hb);
  if (!Number.isFinite(ts) || Date.now() - ts > 45_000) {
    throw new Error(`Document worker heartbeat stale (${hb})`);
  }
};

export interface HealthRouterOptions {
  readonly requireWorkerHealth?: boolean;
}

export const createHealthRouter = (
  prisma: PrismaClient,
  redis: Redis,
  options?: HealthRouterOptions,
): Router => {
  const router = Router();

  router.get("/live", (_req, res) => {
    res.status(200).json({
      status: "ok",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  router.get("/worker", async (_req, res) => {
    const report = await runHealthChecks([
      {
        name: "worker",
        critical: true,
        check: () => checkWorkerHeartbeat(redis),
      },
    ]);
    res.status(report.status === "down" ? 503 : 200).json(report);
  });

  router.get("/ready", async (_req, res) => {
    const report = await runHealthChecks([
      {
        name: "postgres",
        critical: true,
        check: async () => {
          await prisma.$queryRaw`SELECT 1`;
        },
      },
      {
        name: "redis",
        critical: true,
        check: async () => {
          const pong = await redis.ping();
          if (pong !== "PONG") {
            throw new Error(`Unexpected Redis PING response: ${pong}`);
          }
        },
      },
      {
        name: "worker",
        critical: options?.requireWorkerHealth ?? false,
        check: () => checkWorkerHeartbeat(redis),
      },
    ]);

    const statusCode = report.status === "down" ? 503 : 200;
    res.status(statusCode).json(report);
  });

  return router;
};
