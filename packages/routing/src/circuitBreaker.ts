import type { Redis } from "ioredis";
import type { ProviderSlug } from "@nexvision/providers";

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitStatus {
  readonly state: CircuitState;
  readonly failures: number;
  readonly openedUntilMs: number | null;
}

export interface CircuitBreakerOptions {
  readonly failureThreshold: number;
  readonly windowMs: number;
  readonly cooldownMs: number;
}

const DEFAULT_CB_OPTIONS: CircuitBreakerOptions = {
  failureThreshold: 3,
  windowMs: 60_000,
  cooldownMs: 30_000,
};

export interface CircuitBreakerStore {
  canAttemptProvider(provider: ProviderSlug, nowMs?: number): Promise<boolean>;
  getProviderStatus(provider: ProviderSlug, nowMs?: number): Promise<CircuitStatus>;
  recordProviderSuccess(provider: ProviderSlug): Promise<void>;
  recordProviderFailure(provider: ProviderSlug, nowMs?: number): Promise<CircuitStatus>;
  isModelAvailable(provider: ProviderSlug, modelId: string, nowMs?: number): Promise<boolean>;
  markModelUnavailable(provider: ProviderSlug, modelId: string, cooldownMs?: number, nowMs?: number): Promise<void>;
  markModelAvailable(provider: ProviderSlug, modelId: string): Promise<void>;
}

export class RedisCircuitBreaker implements CircuitBreakerStore {
  private readonly cfg: CircuitBreakerOptions;

  constructor(
    private readonly redis: Redis,
    options: Partial<CircuitBreakerOptions> = {},
  ) {
    this.cfg = { ...DEFAULT_CB_OPTIONS, ...options };
  }

  private failKey(provider: ProviderSlug): string {
    return `cb:provider:failures:${provider}`;
  }

  private openKey(provider: ProviderSlug): string {
    return `cb:provider:open_until:${provider}`;
  }

  private modelUnavailableKey(provider: ProviderSlug, modelId: string): string {
    return `cb:model:down:${provider}:${modelId}`;
  }

  public async getProviderStatus(provider: ProviderSlug, nowMs = Date.now()): Promise<CircuitStatus> {
    const [rawOpen, rawFails] = await Promise.all([
      this.redis.get(this.openKey(provider)),
      this.redis.get(this.failKey(provider)),
    ]);

    const failures = rawFails ? Number(rawFails) : 0;
    const openedUntilMs = rawOpen ? Number(rawOpen) : null;

    if (openedUntilMs !== null && openedUntilMs > nowMs) {
      return { state: "OPEN", failures, openedUntilMs };
    }
    if (openedUntilMs !== null && openedUntilMs <= nowMs) {
      return { state: "HALF_OPEN", failures, openedUntilMs };
    }
    return { state: "CLOSED", failures, openedUntilMs: null };
  }

  public async canAttemptProvider(provider: ProviderSlug, nowMs = Date.now()): Promise<boolean> {
    const status = await this.getProviderStatus(provider, nowMs);
    return status.state !== "OPEN";
  }

  public async recordProviderSuccess(provider: ProviderSlug): Promise<void> {
    await this.redis.del(this.failKey(provider), this.openKey(provider));
  }

  public async recordProviderFailure(provider: ProviderSlug, nowMs = Date.now()): Promise<CircuitStatus> {
    const fKey = this.failKey(provider);
    const pipeline = this.redis.pipeline();
    pipeline.incr(fKey);
    pipeline.pexpire(fKey, this.cfg.windowMs, "NX");
    const res = await pipeline.exec();
    const failures = Number(res?.[0]?.[1] ?? 1);

    if (failures >= this.cfg.failureThreshold) {
      const openedUntilMs = nowMs + this.cfg.cooldownMs;
      await this.redis.set(this.openKey(provider), String(openedUntilMs), "PX", this.cfg.cooldownMs * 2);
      return { state: "OPEN", failures, openedUntilMs };
    }

    return { state: "CLOSED", failures, openedUntilMs: null };
  }

  public async isModelAvailable(provider: ProviderSlug, modelId: string): Promise<boolean> {
    const val = await this.redis.get(this.modelUnavailableKey(provider, modelId));
    return val === null;
  }

  public async markModelUnavailable(
    provider: ProviderSlug,
    modelId: string,
    cooldownMs = 120_000,
  ): Promise<void> {
    await this.redis.set(this.modelUnavailableKey(provider, modelId), "1", "PX", cooldownMs);
  }

  public async markModelAvailable(provider: ProviderSlug, modelId: string): Promise<void> {
    await this.redis.del(this.modelUnavailableKey(provider, modelId));
  }
}

export class InMemoryCircuitBreaker implements CircuitBreakerStore {
  private readonly cfg: CircuitBreakerOptions;
  private readonly providerFailures = new Map<ProviderSlug, { count: number; expiresAt: number }>();
  private readonly providerOpenUntil = new Map<ProviderSlug, number>();
  private readonly modelDownUntil = new Map<string, number>();

  constructor(options: Partial<CircuitBreakerOptions> = {}) {
    this.cfg = { ...DEFAULT_CB_OPTIONS, ...options };
  }

  public async getProviderStatus(provider: ProviderSlug, nowMs = Date.now()): Promise<CircuitStatus> {
    const failEntry = this.providerFailures.get(provider);
    const failures = failEntry && failEntry.expiresAt > nowMs ? failEntry.count : 0;
    const openedUntil = this.providerOpenUntil.get(provider) ?? null;
    if (openedUntil !== null && openedUntil > nowMs) {
      return { state: "OPEN", failures, openedUntilMs: openedUntil };
    }
    if (openedUntil !== null && openedUntil <= nowMs) {
      return { state: "HALF_OPEN", failures, openedUntilMs: openedUntil };
    }
    return { state: "CLOSED", failures, openedUntilMs: null };
  }

  public async canAttemptProvider(provider: ProviderSlug, nowMs = Date.now()): Promise<boolean> {
    return (await this.getProviderStatus(provider, nowMs)).state !== "OPEN";
  }

  public async recordProviderSuccess(provider: ProviderSlug): Promise<void> {
    this.providerFailures.delete(provider);
    this.providerOpenUntil.delete(provider);
  }

  public async recordProviderFailure(provider: ProviderSlug, nowMs = Date.now()): Promise<CircuitStatus> {
    const cur = this.providerFailures.get(provider);
    const nextCount = cur && cur.expiresAt > nowMs ? cur.count + 1 : 1;
    this.providerFailures.set(provider, { count: nextCount, expiresAt: nowMs + this.cfg.windowMs });
    if (nextCount >= this.cfg.failureThreshold) {
      const openedUntilMs = nowMs + this.cfg.cooldownMs;
      this.providerOpenUntil.set(provider, openedUntilMs);
      return { state: "OPEN", failures: nextCount, openedUntilMs };
    }
    return { state: "CLOSED", failures: nextCount, openedUntilMs: null };
  }

  public async isModelAvailable(provider: ProviderSlug, modelId: string, nowMs = Date.now()): Promise<boolean> {
    const until = this.modelDownUntil.get(`${provider}:${modelId}`);
    return until === undefined || until <= nowMs;
  }

  public async markModelUnavailable(
    provider: ProviderSlug,
    modelId: string,
    cooldownMs = 120_000,
    nowMs = Date.now(),
  ): Promise<void> {
    this.modelDownUntil.set(`${provider}:${modelId}`, nowMs + cooldownMs);
  }

  public async markModelAvailable(provider: ProviderSlug, modelId: string): Promise<void> {
    this.modelDownUntil.delete(`${provider}:${modelId}`);
  }
}
