import { z } from "zod";
import { parseMasterKeyHex } from "@nexvision/shared";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_ORIGIN: z.string().url().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  NEXVISION_MASTER_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "Must be a 64-character hex string"),
  NEXVISION_MASTER_KEY_VERSION: z.coerce.number().int().min(1).default(1),
  NEXVISION_PREVIOUS_MASTER_KEYS: z.string().optional(),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  ALLOW_LOCAL_PROVIDER_URLS: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  ENABLE_INLINE_WORKER: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  STORAGE_LOCAL_DIR: z.string().optional(),
  ENABLE_STDIO_MCP: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  ALLOWED_STDIO_COMMANDS: z.string().optional(),
  ALLOWED_MCP_HTTP_HOSTS: z.string().optional(),
  AGENT_DEFAULT_MAX_STEPS: z.coerce.number().int().min(1).max(30).default(8),
  AGENT_DEFAULT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(50).default(12),
  AGENT_DEFAULT_MAX_RUNTIME_MS: z.coerce.number().int().min(5000).max(600_000).default(120_000),
  AGENT_MAX_CONCURRENT_RUNS: z.coerce.number().int().min(1).max(20).default(5),
  ENABLE_BROWSER_RESEARCH: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  ENABLE_CODING_AGENT: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  ALLOWED_CODING_REPO_ROOTS: z.string().optional(),
  MAX_SCHEDULES_PER_WORKSPACE: z.coerce.number().int().min(1).max(200).default(25),
  REQUIRE_WORKER_HEALTH: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(30 * 86400).default(7 * 86400),
  BILLING_WEBHOOK_SECRET: z.string().optional(),
  BILLING_TAX_BASIS_POINTS: z.coerce.number().int().min(0).max(5000).default(0),
  BILLING_TAX_LABEL: z.string().trim().min(1).max(40).default("Tax"),
  BILLING_GRACE_PERIOD_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  DB_POOL_MAX: z.coerce.number().int().min(2).max(200).default(20),
  DB_POOL_IDLE_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(5000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  API_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  DOCUMENT_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  DOCUMENT_JOB_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600_000).default(120_000),
  PROVIDER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(20),
  ALLOW_INSECURE_ORIGIN: z
    .string()
    .optional()
    .transform((v) => v === "true"),
});

export interface AppConfig {
  readonly nodeEnv: "development" | "test" | "production";
  readonly port: number;
  readonly appOrigin: string;
  readonly logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly activeMasterKeyVersion: number;
  readonly masterKeysByVersion: ReadonlyMap<number, Buffer>;
  readonly sessionSecret: string;
  readonly allowLocalProviderUrls: boolean;
  readonly enableInlineWorker: boolean;
  readonly enableStdioMcp: boolean;
  readonly allowedStdioCommands: readonly string[];
  readonly allowedMcpHttpHosts: readonly string[];
  readonly agentDefaultMaxSteps: number;
  readonly agentDefaultMaxToolCalls: number;
  readonly agentDefaultMaxRuntimeMs: number;
  readonly agentMaxConcurrentRuns: number;
  readonly enableBrowserResearch: boolean;
  readonly enableCodingAgent: boolean;
  readonly allowedCodingRepoRoots: readonly string[];
  readonly maxSchedulesPerWorkspace: number;
  readonly requireWorkerHealth: boolean;
  readonly storageLocalDir?: string;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  readonly billingWebhookSecret?: string;
  readonly billingTaxBasisPoints: number;
  readonly billingTaxLabel: string;
  readonly billingGracePeriodDays: number;
  readonly dbPoolMax: number;
  readonly dbPoolIdleMs: number;
  readonly dbConnectTimeoutMs: number;
  readonly dbStatementTimeoutMs: number;
  readonly apiRequestTimeoutMs: number;
  readonly documentWorkerConcurrency: number;
  readonly documentJobTimeoutMs: number;
  readonly providerMaxConcurrency: number;
  readonly allowInsecureOrigin: boolean;
}

const parsePreviousKeys = (raw: string | undefined): Map<number, Buffer> => {
  const map = new Map<number, Buffer>();
  if (!raw || !raw.trim()) return map;
  // Format: "1:<64hex>,2:<64hex>"
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      throw new Error("NEXVISION_PREVIOUS_MASTER_KEYS entries must follow '<version>:<64hex>'.");
    }
    const ver = Number(trimmed.slice(0, colonIdx));
    const hex = trimmed.slice(colonIdx + 1);
    if (!Number.isInteger(ver) || ver < 1) {
      throw new Error(`Invalid master key version '${trimmed.slice(0, colonIdx)}'.`);
    }
    map.set(ver, parseMasterKeyHex(hex));
  }
  return map;
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): AppConfig => {
  const parsed = envSchema.parse(env);
  if (parsed.NODE_ENV === "production") {
    if (
      parsed.NEXVISION_MASTER_KEY.toLowerCase() ===
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    ) {
      throw new Error("NEXVISION_MASTER_KEY cannot use the development placeholder in production.");
    }
    if (parsed.SESSION_SECRET.startsWith("replace-with-") || parsed.SESSION_SECRET.includes("dev-secret")) {
      throw new Error("SESSION_SECRET cannot use a development placeholder in production.");
    }
    if (!parsed.ALLOW_INSECURE_ORIGIN && !parsed.APP_ORIGIN.startsWith("https://")) {
      throw new Error("APP_ORIGIN must use https:// in production unless ALLOW_INSECURE_ORIGIN=true.");
    }
  }
  const keys = parsePreviousKeys(parsed.NEXVISION_PREVIOUS_MASTER_KEYS);
  keys.set(parsed.NEXVISION_MASTER_KEY_VERSION, parseMasterKeyHex(parsed.NEXVISION_MASTER_KEY));

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    appOrigin: parsed.APP_ORIGIN,
    logLevel: parsed.LOG_LEVEL,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    activeMasterKeyVersion: parsed.NEXVISION_MASTER_KEY_VERSION,
    masterKeysByVersion: keys,
    sessionSecret: parsed.SESSION_SECRET,
    allowLocalProviderUrls: parsed.ALLOW_LOCAL_PROVIDER_URLS,
    enableInlineWorker:
      parsed.NODE_ENV === "production"
        ? env.ENABLE_INLINE_WORKER === "true"
        : parsed.ENABLE_INLINE_WORKER,
    enableStdioMcp: parsed.ENABLE_STDIO_MCP,
    allowedStdioCommands: (parsed.ALLOWED_STDIO_COMMANDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    allowedMcpHttpHosts: (parsed.ALLOWED_MCP_HTTP_HOSTS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    agentDefaultMaxSteps: parsed.AGENT_DEFAULT_MAX_STEPS,
    agentDefaultMaxToolCalls: parsed.AGENT_DEFAULT_MAX_TOOL_CALLS,
    agentDefaultMaxRuntimeMs: parsed.AGENT_DEFAULT_MAX_RUNTIME_MS,
    agentMaxConcurrentRuns: parsed.AGENT_MAX_CONCURRENT_RUNS,
    enableBrowserResearch: parsed.ENABLE_BROWSER_RESEARCH,
    enableCodingAgent: parsed.ENABLE_CODING_AGENT,
    allowedCodingRepoRoots: (parsed.ALLOWED_CODING_REPO_ROOTS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    maxSchedulesPerWorkspace: parsed.MAX_SCHEDULES_PER_WORKSPACE,
    requireWorkerHealth:
      parsed.REQUIRE_WORKER_HEALTH ?? parsed.NODE_ENV === "production",
    ...(parsed.STORAGE_LOCAL_DIR ? { storageLocalDir: parsed.STORAGE_LOCAL_DIR } : {}),
    accessTokenTtlSeconds: parsed.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: parsed.REFRESH_TOKEN_TTL_SECONDS,
    ...(parsed.BILLING_WEBHOOK_SECRET
      ? { billingWebhookSecret: parsed.BILLING_WEBHOOK_SECRET }
      : {}),
    billingTaxBasisPoints: parsed.BILLING_TAX_BASIS_POINTS,
    billingTaxLabel: parsed.BILLING_TAX_LABEL,
    billingGracePeriodDays: parsed.BILLING_GRACE_PERIOD_DAYS,
    dbPoolMax: parsed.DB_POOL_MAX,
    dbPoolIdleMs: parsed.DB_POOL_IDLE_MS,
    dbConnectTimeoutMs: parsed.DB_CONNECT_TIMEOUT_MS,
    dbStatementTimeoutMs: parsed.DB_STATEMENT_TIMEOUT_MS,
    apiRequestTimeoutMs: parsed.API_REQUEST_TIMEOUT_MS,
    documentWorkerConcurrency: parsed.DOCUMENT_WORKER_CONCURRENCY,
    documentJobTimeoutMs: parsed.DOCUMENT_JOB_TIMEOUT_MS,
    providerMaxConcurrency: parsed.PROVIDER_MAX_CONCURRENCY,
    allowInsecureOrigin: parsed.ALLOW_INSECURE_ORIGIN,
  };
};
