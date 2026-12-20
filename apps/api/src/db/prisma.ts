import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import type { AppLogger } from "@nexvision/observability";
import { PrismaClient } from "../generated/prisma/client.js";

export interface PrismaPoolOptions {
  readonly max?: number;
  readonly idleTimeoutMillis?: number;
  readonly connectionTimeoutMillis?: number;
  readonly statementTimeoutMs?: number;
  readonly logger?: AppLogger;
}

export interface PrismaPoolStats {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}

export interface PrismaDatabaseHandle {
  readonly prisma: PrismaClient;
  readonly pool: Pool;
  getPoolStats(): PrismaPoolStats;
  close(): Promise<void>;
}

export const createPrismaDatabase = (
  connectionString: string,
  options?: PrismaPoolOptions,
): PrismaDatabaseHandle => {
  const pool = new Pool({
    connectionString,
    max: options?.max ?? 20,
    idleTimeoutMillis: options?.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options?.connectionTimeoutMillis ?? 5_000,
    statement_timeout: options?.statementTimeoutMs ?? 30_000,
    allowExitOnIdle: false,
  });

  pool.on("error", (err) => {
    options?.logger?.error({ err }, "pg_pool_idle_client_error");
  });

  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  return {
    prisma,
    pool,
    getPoolStats: () => ({
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount,
    }),
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
};
