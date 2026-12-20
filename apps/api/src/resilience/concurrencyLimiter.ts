import { appError } from "@nexvision/shared";

export interface ProviderConcurrencySnapshot {
  readonly provider: string;
  readonly active: number;
  readonly maxConcurrent: number;
}

/**
 * Per-provider bounded concurrency limiter with backpressure protection.
 * Prevents one slow or degraded AI provider from exhausting Node sockets
 * or starving healthy providers.
 */
export class ProviderConcurrencyLimiter {
  private readonly activeByProvider = new Map<string, number>();

  constructor(private readonly maxConcurrentPerProvider: number = 20) {}

  public acquire(provider: string): () => void {
    const current = this.activeByProvider.get(provider) ?? 0;
    if (current >= this.maxConcurrentPerProvider) {
      throw appError(
        "RATE_LIMITED",
        `Provider '${provider}' reached max concurrent dispatch limit (${this.maxConcurrentPerProvider}). Please retry shortly.`,
        429,
        {
          retryable: true,
          details: { provider, maxConcurrent: this.maxConcurrentPerProvider },
        },
      );
    }
    this.activeByProvider.set(provider, current + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.activeByProvider.get(provider) ?? 1) - 1;
      if (next <= 0) {
        this.activeByProvider.delete(provider);
      } else {
        this.activeByProvider.set(provider, next);
      }
    };
  }

  public async run<T>(provider: string, fn: () => Promise<T>): Promise<T> {
    const release = this.acquire(provider);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  public getSnapshot(): readonly ProviderConcurrencySnapshot[] {
    return Array.from(this.activeByProvider.entries()).map(([provider, active]) => ({
      provider,
      active,
      maxConcurrent: this.maxConcurrentPerProvider,
    }));
  }
}
