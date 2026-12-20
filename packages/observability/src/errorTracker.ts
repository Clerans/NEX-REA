import { createHash } from "node:crypto";

export type ErrorClassification = "EXPECTED_BUSINESS" | "UNEXPECTED_SYSTEM";

export interface TrackedErrorGroup {
  readonly fingerprint: string;
  readonly category: ErrorClassification;
  readonly code: string;
  readonly message: string;
  readonly service: string;
  readonly count: number;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly lastCorrelationId?: string;
  readonly lastTraceId?: string;
}

export class ErrorTracker {
  private readonly groups = new Map<string, TrackedErrorGroup>();
  private readonly maxGroups = 200;

  public capture(params: {
    readonly code: string;
    readonly message: string;
    readonly category: ErrorClassification;
    readonly service: string;
    readonly correlationId?: string;
    readonly traceId?: string;
  }): TrackedErrorGroup {
    const fingerprint = createHash("sha256")
      .update(`${params.service}:${params.category}:${params.code}:${params.message.slice(0, 120)}`)
      .digest("hex")
      .slice(0, 16);

    const now = new Date().toISOString();
    const existing = this.groups.get(fingerprint);
    const next: TrackedErrorGroup = existing
      ? {
          ...existing,
          count: existing.count + 1,
          lastSeenAt: now,
          ...(params.correlationId ? { lastCorrelationId: params.correlationId } : {}),
          ...(params.traceId ? { lastTraceId: params.traceId } : {}),
        }
      : {
          fingerprint,
          category: params.category,
          code: params.code,
          message: params.message.slice(0, 240),
          service: params.service,
          count: 1,
          firstSeenAt: now,
          lastSeenAt: now,
          ...(params.correlationId ? { lastCorrelationId: params.correlationId } : {}),
          ...(params.traceId ? { lastTraceId: params.traceId } : {}),
        };

    if (!existing && this.groups.size >= this.maxGroups) {
      const oldestKey = this.groups.keys().next().value;
      if (oldestKey) this.groups.delete(oldestKey);
    }
    this.groups.set(fingerprint, next);
    return next;
  }

  public listGroups(limit = 50): readonly TrackedErrorGroup[] {
    return Array.from(this.groups.values())
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, Math.min(200, Math.max(1, limit)));
  }
}
