import type { Redis } from "ioredis";

export interface BruteForceConfig {
  readonly maxAttempts: number;
  readonly windowSeconds: number;
  readonly lockoutSeconds: number;
}

const DEFAULT_CONFIG: BruteForceConfig = {
  maxAttempts: 5,
  windowSeconds: 15 * 60,
  lockoutSeconds: 15 * 60,
};

export class LoginBruteForceGuard {
  private readonly cfg: BruteForceConfig;

  constructor(
    private readonly redis: Redis,
    config: Partial<BruteForceConfig> = {},
  ) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
  }

  private emailFailKey(email: string): string {
    return `auth:fail:email:${email.trim().toLowerCase()}`;
  }

  private ipFailKey(ip: string): string {
    return `auth:fail:ip:${ip}`;
  }

  private lockKey(email: string): string {
    return `auth:lock:email:${email.trim().toLowerCase()}`;
  }

  public async checkBlocked(email: string, ip: string): Promise<{ readonly blocked: boolean; readonly retryAfterSeconds: number }> {
    const [lockTtl, ipCount] = await Promise.all([
      this.redis.ttl(this.lockKey(email)),
      this.redis.get(this.ipFailKey(ip)),
    ]);

    if (lockTtl > 0) {
      return { blocked: true, retryAfterSeconds: lockTtl };
    }

    const ipAttempts = ipCount ? Number(ipCount) : 0;
    if (ipAttempts >= this.cfg.maxAttempts * 3) {
      const ipTtl = await this.redis.ttl(this.ipFailKey(ip));
      return { blocked: true, retryAfterSeconds: Math.max(1, ipTtl) };
    }

    return { blocked: false, retryAfterSeconds: 0 };
  }

  public async recordFailure(email: string, ip: string): Promise<{ readonly locked: boolean; readonly attempts: number }> {
    const eKey = this.emailFailKey(email);
    const iKey = this.ipFailKey(ip);

    const pipeline = this.redis.pipeline();
    pipeline.incr(eKey);
    pipeline.expire(eKey, this.cfg.windowSeconds, "NX");
    pipeline.incr(iKey);
    pipeline.expire(iKey, this.cfg.windowSeconds, "NX");
    const results = await pipeline.exec();

    const emailAttempts = Number(results?.[0]?.[1] ?? 1);
    if (emailAttempts >= this.cfg.maxAttempts) {
      await this.redis.set(this.lockKey(email), "1", "EX", this.cfg.lockoutSeconds);
      return { locked: true, attempts: emailAttempts };
    }

    return { locked: false, attempts: emailAttempts };
  }

  public async clearFailures(email: string): Promise<void> {
    await this.redis.del(this.emailFailKey(email), this.lockKey(email));
  }
}
