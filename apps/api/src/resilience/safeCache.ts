export interface SafeCacheEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
}

export interface SafeCacheStats {
  readonly size: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly misses: number;
  readonly coalesced: number;
}

/**
 * Bounded, TTL-enforced in-memory cache with single-flight miss coalescing.
 * Intended strictly for non-sensitive public/static catalogs or explicitly
 * tenant-isolated keys — never for auth/session/credential state.
 */
export class SafeTtlCache<T> {
  private readonly store = new Map<string, SafeCacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private hits = 0;
  private misses = 0;
  private coalesced = 0;

  constructor(
    private readonly options: {
      readonly maxEntries?: number;
      readonly defaultTtlMs?: number;
    } = {},
  ) {}

  private get maxEntries(): number {
    return this.options.maxEntries ?? 500;
  }

  private get defaultTtlMs(): number {
    return this.options.defaultTtlMs ?? 60_000;
  }

  public get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAtMs) {
      this.store.delete(key);
      return undefined;
    }
    this.hits += 1;
    // Refresh insertion order for LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: T, ttlMs: number = this.defaultTtlMs): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAtMs: Date.now() + ttlMs,
    });
  }

  public invalidate(key: string): void {
    this.store.delete(key);
  }

  public invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  public clear(): void {
    this.store.clear();
  }

  public async getOrSet(
    key: string,
    loader: () => Promise<T>,
    ttlMs: number = this.defaultTtlMs,
  ): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) {
      return cached;
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      this.coalesced += 1;
      return pending;
    }

    this.misses += 1;
    const promise = loader()
      .then((val) => {
        this.set(key, val, ttlMs);
        return val;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  public getStats(): SafeCacheStats {
    return {
      size: this.store.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      coalesced: this.coalesced,
    };
  }
}
