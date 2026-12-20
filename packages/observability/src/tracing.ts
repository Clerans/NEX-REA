import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly sampled: boolean;
}

export interface RecordedSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: "SERVER" | "CLIENT" | "INTERNAL" | "PRODUCER" | "CONSUMER";
  readonly startTimeMs: number;
  readonly durationMs: number;
  readonly status: "OK" | "ERROR";
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
  readonly errorMessage?: string;
}

export interface SpanExporter {
  exportSpans(spans: readonly RecordedSpan[]): Promise<void>;
  shutdown?(): Promise<void>;
}

const SENSITIVE_ATTR_KEYS = new Set([
  "password",
  "token",
  "secret",
  "apiKey",
  "authorization",
  "prompt",
  "completion",
  "content",
  "body",
]);

export const parseTraceparent = (
  header: string | undefined,
): { readonly traceId: string; readonly parentSpanId: string; readonly sampled: boolean } | null => {
  if (!header) return null;
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(header.trim().toLowerCase());
  if (!m) return null;
  const [, traceId, parentSpanId, flags] = m;
  if (!traceId || !parentSpanId || /^0+$/.test(traceId) || /^0+$/.test(parentSpanId)) return null;
  return {
    traceId,
    parentSpanId,
    sampled: (parseInt(flags!, 16) & 0x01) === 1,
  };
};

export const formatTraceparent = (ctx: TraceContext): string =>
  `00-${ctx.traceId}-${ctx.spanId}-${ctx.sampled ? "01" : "00"}`;

export class TraceManager {
  private readonly als = new AsyncLocalStorage<TraceContext>();
  private readonly spans: RecordedSpan[] = [];
  private readonly pendingExport: RecordedSpan[] = [];
  private exporterFailures = 0;

  constructor(
    private readonly options: {
      readonly sampleRate?: number;
      readonly maxSpans?: number;
      readonly exporter?: SpanExporter;
      readonly exportTimeoutMs?: number;
    } = {},
  ) {}

  public getCurrentContext(): TraceContext | undefined {
    return this.als.getStore();
  }

  public getTraceparent(): string | undefined {
    const ctx = this.als.getStore();
    return ctx ? formatTraceparent(ctx) : undefined;
  }

  public getRecentSpans(limit = 50): readonly RecordedSpan[] {
    return this.spans.slice(-Math.min(200, Math.max(1, limit))).reverse();
  }

  public getExporterStats() {
    return {
      bufferedSpans: this.spans.length,
      pendingExportCount: this.pendingExport.length,
      exporterFailures: this.exporterFailures,
    };
  }

  private sanitizeAttributes(
    attrs: Record<string, string | number | boolean> | undefined,
  ): Record<string, string | number | boolean> {
    if (!attrs) return {};
    const out: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (SENSITIVE_ATTR_KEYS.has(k)) continue;
      out[k] = typeof v === "string" ? v.slice(0, 160) : v;
    }
    return out;
  }

  public async runInSpan<T>(
    params: {
      readonly name: string;
      readonly kind?: RecordedSpan["kind"];
      readonly parentTraceparent?: string;
      readonly attributes?: Record<string, string | number | boolean>;
    },
    fn: (ctx: TraceContext) => Promise<T>,
  ): Promise<T> {
    const current = this.als.getStore();
    const parsedParent = !current ? parseTraceparent(params.parentTraceparent) : null;

    const rate = this.options.sampleRate ?? 1.0;
    const sampled =
      current !== undefined
        ? current.sampled
        : parsedParent !== null
          ? parsedParent.sampled
          : Math.random() < rate;

    const parentSpanId = current?.spanId ?? parsedParent?.parentSpanId;
    const ctx: TraceContext = {
      traceId: current?.traceId ?? parsedParent?.traceId ?? randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      ...(parentSpanId ? { parentSpanId } : {}),
      sampled,
    };

    const start = performance.now();
    const startTimeMs = Date.now();
    let status: "OK" | "ERROR" = "OK";
    let errorMessage: string | undefined;

    try {
      return await this.als.run(ctx, () => fn(ctx));
    } catch (err) {
      status = "ERROR";
      errorMessage = err instanceof Error ? err.message.slice(0, 200) : "Unknown error";
      throw err;
    } finally {
      if (sampled) {
        const span: RecordedSpan = {
          traceId: ctx.traceId,
          spanId: ctx.spanId,
          ...(ctx.parentSpanId ? { parentSpanId: ctx.parentSpanId } : {}),
          name: params.name,
          kind: params.kind ?? "INTERNAL",
          startTimeMs,
          durationMs: Math.round((performance.now() - start) * 100) / 100,
          status,
          attributes: this.sanitizeAttributes(params.attributes),
          ...(errorMessage ? { errorMessage } : {}),
        };
        const max = this.options.maxSpans ?? 500;
        this.spans.push(span);
        if (this.spans.length > max) {
          this.spans.shift();
        }
        if (this.options.exporter) {
          this.pendingExport.push(span);
          if (this.pendingExport.length > max) {
            this.pendingExport.shift();
          }
          void this.flush().catch(() => undefined);
        }
      }
    }
  }

  public async flush(): Promise<void> {
    if (!this.options.exporter || this.pendingExport.length === 0) return;
    const batch = this.pendingExport.splice(0, 50);
    const timeoutMs = this.options.exportTimeoutMs ?? 1500;
    try {
      await Promise.race([
        this.options.exporter.exportSpans(batch),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error("Span export timeout")), timeoutMs),
        ),
      ]);
    } catch {
      this.exporterFailures += 1;
    }
  }

  public async shutdown(): Promise<void> {
    await this.flush();
    if (this.options.exporter?.shutdown) {
      await this.options.exporter.shutdown().catch(() => undefined);
    }
  }
}
